#!/usr/bin/env python3
"""
World Tap — バックエンド（Python 標準ライブラリのみ / pip 不要）

役割
  1. 静的ファイル（index.html）の配信
  2. 共有ドキュメントストア（room / participant / game / answer / leaderboard）
  3. Server-Sent Events による変更のリアルタイム配信

設計
  - フロントの GameStore アダプタと 1:1 対応する最小 API。
    パスは `rooms/ABCD` のようなスラッシュ区切りで、偶数セグメント=ドキュメント、
    奇数セグメント=コレクション（Artifact の db capability と同じ規約）。
  - 書き込みは常に「そのドキュメント全体」または「浅い再帰マージ」。
    参加者ごとに別ドキュメントなので、20人が同時に書いても互いを壊さない。
  - 変更は全購読者へ push する。クライアント側は購読中のパスだけ拾う。
  - ストア全体を JSON ファイルへ非同期に保存するので、再起動しても
    通算ランキングは残る。

起動
    python server/server.py                # http://0.0.0.0:8000
    python server/server.py --port 8080 --root . --data server/data/store.json
"""

import argparse
import json
import sys
import mimetypes
import os
import queue
import re
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlparse

# ---------------------------------------------------------------- 定数
SEGMENT_RE = re.compile(r'^[A-Za-z0-9_.~:@+-]{1,200}$')
ANSWER_PATH_RE = re.compile(r'^games/[^/]+/answers/[^/]+$')
MAX_SEGMENTS = 16
MAX_PATH_BYTES = 1000
MAX_DOC_BYTES = 256 * 1024          # 1ドキュメント 256KiB
MAX_DOCS = 20000                    # ストア全体のドキュメント数上限
ROOM_TTL_SEC = 24 * 3600            # 無操作のルームを掃除するまでの時間
SAVE_DEBOUNCE_SEC = 2.0
SSE_KEEPALIVE_SEC = 20.0
EVENT_QUEUE_MAX = 500


def valid_path(path, want_doc=True):
    """パス文法の検証。want_doc=True ならドキュメント（偶数セグメント）。"""
    if not isinstance(path, str) or not path or len(path.encode('utf-8')) > MAX_PATH_BYTES:
        return False
    segs = path.split('/')
    if not (1 <= len(segs) <= MAX_SEGMENTS):
        return False
    for s in segs:
        if s in ('.', '..') or not SEGMENT_RE.match(s):
            return False
    return (len(segs) % 2 == 0) if want_doc else (len(segs) % 2 == 1)


def deep_merge(base, patch):
    """update 用の再帰マージ。辞書以外（配列含む）はまるごと置き換える。"""
    out = dict(base)
    for k, v in patch.items():
        if isinstance(v, dict) and isinstance(out.get(k), dict):
            out[k] = deep_merge(out[k], v)
        else:
            out[k] = v
    return out


# ---------------------------------------------------------------- ストア
class Store:
    def __init__(self, data_path):
        self.data_path = data_path
        self.lock = threading.RLock()
        self.docs = {}          # path -> data(dict)
        self.rev = 0
        self.leases = {}        # path -> (holder, expires_at)
        self.subscribers = set()
        self._dirty = False
        self._load()

    # ---- 永続化 ----
    def _load(self):
        if not self.data_path or not os.path.exists(self.data_path):
            return
        try:
            with open(self.data_path, 'r', encoding='utf-8') as f:
                blob = json.load(f)
            self.docs = blob.get('docs', {})
            self.rev = int(blob.get('rev', 0))
            print('[store] loaded %d documents (rev %d)' % (len(self.docs), self.rev))
        except Exception as e:
            print('[store] load failed:', e)

    def save_if_dirty(self):
        with self.lock:
            if not self._dirty or not self.data_path:
                return
            blob = {'docs': self.docs, 'rev': self.rev}
            self._dirty = False
        tmp = self.data_path + '.tmp'
        os.makedirs(os.path.dirname(self.data_path) or '.', exist_ok=True)
        with open(tmp, 'w', encoding='utf-8') as f:
            json.dump(blob, f, ensure_ascii=False, separators=(',', ':'))
        os.replace(tmp, self.data_path)

    # ---- 購読 ----
    def subscribe(self):
        q = queue.Queue(maxsize=EVENT_QUEUE_MAX)
        with self.lock:
            self.subscribers.add(q)
        return q

    def unsubscribe(self, q):
        with self.lock:
            self.subscribers.discard(q)

    def _emit(self, path, data):
        self.rev += 1
        ev = {'rev': self.rev, 'path': path, 'data': data}
        dead = []
        for q in self.subscribers:
            try:
                q.put_nowait(ev)
            except queue.Full:
                dead.append(q)
        for q in dead:                       # 追いつけない購読者は切る（再接続で復旧する）
            self.subscribers.discard(q)
        self._dirty = True

    # ---- 読み書き ----
    def get(self, path):
        with self.lock:
            return self.docs.get(path)

    def set(self, path, data):
        blob = json.dumps(data, ensure_ascii=False)
        if len(blob.encode('utf-8')) > MAX_DOC_BYTES:
            raise ValueError('document too large')
        with self.lock:
            if path not in self.docs and len(self.docs) >= MAX_DOCS:
                raise ValueError('store is full')
            self.docs[path] = data
            # 途中回答は結果画面に不要。保存は続け、確定回答だけ通知する。
            if not ANSWER_PATH_RE.match(path) or data.get('finalized') is True:
                self._emit(path, data)
            return self.rev

    def update(self, path, patch):
        with self.lock:
            cur = self.docs.get(path)
            if cur is None:
                raise KeyError('document does not exist')
            merged = deep_merge(cur, patch)
            self.docs[path] = merged
            self._emit(path, merged)
            return self.rev

    def delete(self, path):
        with self.lock:
            existed = self.docs.pop(path, None) is not None
            self.leases.pop(path, None)
            if existed:
                self._emit(path, None)
            return existed

    def leave_room(self, room_id, pid, host_hash=None):
        """参加者を退出させ、ホストなら部屋をロビーへ戻す。

        pagehide/sendBeacon からも呼ばれるため、ホスト離脱とゲームの
        一時データ削除を同じロック内で扱い、残った参加者を詰ませない。
        """
        room_path = 'rooms/' + room_id
        part_path = room_path + '/participants/' + pid
        with self.lock:
            participant = self.docs.get(part_path)
            if participant is None:
                return {'left': False, 'hostReleased': False, 'gameReset': False}
            room = self.docs.get(room_path)
            is_host = bool(
                room and host_hash and room.get('hostHash') == host_hash
                and (room.get('hostPid') == pid or (not room.get('hostPid') and participant.get('host')))
            )
            self.docs.pop(part_path, None)
            self.leases.pop(part_path, None)
            self._emit(part_path, None)

            old_gid = room.get('gameId') if is_host and room else None
            if is_host:
                next_room = dict(room)
                next_room.update({
                    'hostPid': None,
                    'hostHash': None,
                    'hostEpoch': int(room.get('hostEpoch') or 0) + 1,
                    'phase': 'LOBBY',
                    'gameId': None,
                    'qIndex': 0,
                    'questionStartsAt': None,
                    'deadlineAt': None,
                    'phaseRev': int(room.get('phaseRev') or 0) + 1,
                    'updatedAt': int(time.time() * 1000),
                    'lastActiveAt': int(time.time() * 1000),
                    'hostGoneAt': int(time.time() * 1000),
                })
                self.docs[room_path] = next_room
                self._emit(room_path, next_room)

                if old_gid:
                    game_prefix = 'games/' + old_gid
                    for p in list(self.docs.keys()):
                        if p == game_prefix or p.startswith(game_prefix + '/'):
                            self.docs.pop(p, None)
                            self.leases.pop(p, None)
                            self._emit(p, None)
            return {'left': True, 'hostReleased': is_host, 'gameReset': bool(old_gid)}

    def list(self, prefix, where=None, limit=0):
        """コレクション直下のドキュメントを返す（孫は含めない）。"""
        head = prefix + '/'
        out = []
        with self.lock:
            for p, d in self.docs.items():
                if not p.startswith(head):
                    continue
                rest = p[len(head):]
                if '/' in rest:
                    continue
                if where and not _match(d, where):
                    continue
                row = dict(d)
                row['__id'] = rest
                out.append(row)
        out.sort(key=lambda r: r['__id'])
        return out[:limit] if limit else out

    def acquire(self, path, holder, ttl_ms):
        """協調的な短期リース。参加登録やランキング書き込みの直列化に使う。"""
        ttl = max(1.0, min(600.0, (ttl_ms or 30000) / 1000.0))
        now = time.time()
        with self.lock:
            cur = self.leases.get(path)
            if cur and cur[1] > now and cur[0] != holder:
                return {'acquired': False, 'expiresAt': cur[1]}
            self.leases[path] = (holder, now + ttl)
            return {'acquired': True, 'expiresAt': now + ttl}

    # ---- 掃除 ----
    def sweep(self):
        """24時間以上動きのない room と、その配下を削除する（leaderboard は残す）。"""
        cutoff = time.time() * 1000 - ROOM_TTL_SEC * 1000
        with self.lock:
            stale_rooms = [
                p.split('/')[1] for p, d in self.docs.items()
                if p.startswith('rooms/') and len(p.split('/')) == 2
                and float(d.get('lastActiveAt') or d.get('createdAt') or 0) < cutoff
            ]
            if not stale_rooms:
                return 0
            game_ids = set()
            for rid in stale_rooms:
                d = self.docs.get('rooms/' + rid) or {}
                if d.get('gameId'):
                    game_ids.add(d['gameId'])
            victims = []
            for p in list(self.docs.keys()):
                for rid in stale_rooms:
                    if p == 'rooms/' + rid or p.startswith('rooms/' + rid + '/'):
                        victims.append(p)
                        break
                else:
                    for gid in game_ids:
                        if p == 'games/' + gid or p.startswith('games/' + gid + '/'):
                            victims.append(p)
                            break
            for p in victims:
                self.docs.pop(p, None)
                self.leases.pop(p, None)
            if victims:
                self._emit('__sweep__', None)
            print('[store] swept %d rooms / %d documents' % (len(stale_rooms), len(victims)))
            return len(victims)


def _match(doc, where):
    for clause in where:
        try:
            field, op, value = clause[0], clause[1], clause[2]
        except Exception:
            return False
        v = doc.get(field)
        try:
            if op == '==' and not (v == value): return False
            elif op == '!=' and not (v != value): return False
            elif op == '<' and not (v is not None and v < value): return False
            elif op == '<=' and not (v is not None and v <= value): return False
            elif op == '>' and not (v is not None and v > value): return False
            elif op == '>=' and not (v is not None and v >= value): return False
        except TypeError:
            return False
    return True


# ---------------------------------------------------------------- HTTP
class Handler(BaseHTTPRequestHandler):
    protocol_version = 'HTTP/1.1'
    server_version = 'WorldTap'

    # --- 補助 ---
    def _cors(self):
        self.send_header('Access-Control-Allow-Origin', '*')
        self.send_header('Access-Control-Allow-Headers', 'content-type')
        self.send_header('Access-Control-Allow-Methods', 'GET, POST, OPTIONS')

    def _json(self, obj, code=200):
        body = json.dumps(obj, ensure_ascii=False).encode('utf-8')
        self.send_response(code)
        self.send_header('Content-Type', 'application/json; charset=utf-8')
        self.send_header('Content-Length', str(len(body)))
        self.send_header('Cache-Control', 'no-store')
        self._cors()
        self.end_headers()
        self.wfile.write(body)

    def _read_json(self):
        n = int(self.headers.get('Content-Length') or 0)
        if n <= 0:
            return {}
        if n > MAX_DOC_BYTES + 4096:
            raise ValueError('body too large')
        return json.loads(self.rfile.read(n).decode('utf-8'))

    def log_message(self, fmt, *args):
        if self.server.verbose:
            super().log_message(fmt, *args)

    def handle_one_request(self):
        # ブラウザが読み込みを中断すると切断例外が上がる。想定内なので静かに閉じる。
        try:
            super().handle_one_request()
        except (ConnectionResetError, ConnectionAbortedError, BrokenPipeError, TimeoutError):
            self.close_connection = True

    # --- ルーティング ---
    def do_OPTIONS(self):
        self.send_response(204)
        self._cors()
        self.send_header('Content-Length', '0')
        self.end_headers()

    def do_GET(self):
        path = urlparse(self.path).path
        if path == '/api/ping':
            return self._json({'ok': True, 'mode': 'shared', 'rev': self.server.store.rev, 'time': int(time.time() * 1000)})
        if path == '/api/events':
            return self._events()
        return self._static(path)

    def do_POST(self):
        path = urlparse(self.path).path
        store = self.server.store
        try:
            body = self._read_json()
        except Exception as e:
            return self._json({'error': 'invalid_argument', 'message': str(e)}, 400)

        try:
            if path == '/api/get':
                p = body.get('path', '')
                if not valid_path(p):
                    raise ValueError('bad document path')
                return self._json({'data': store.get(p)})

            if path == '/api/leave':
                room_id = str(body.get('roomId') or '').upper()
                pid = str(body.get('pid') or '')
                if not re.match(r'^[A-Z0-9]{4}$', room_id) or not SEGMENT_RE.match(pid):
                    raise ValueError('bad room or participant')
                return self._json(store.leave_room(room_id, pid, body.get('hostHash')))

            if path == '/api/snapshot':
                docs = body.get('docs') if isinstance(body.get('docs'), list) else []
                collections = body.get('collections') if isinstance(body.get('collections'), list) else []
                if len(docs) + len(collections) > 32:
                    raise ValueError('too many subscriptions')
                if any(not valid_path(p) for p in docs):
                    raise ValueError('bad snapshot path')
                for item in collections:
                    if not isinstance(item, dict) or not valid_path(item.get('path', ''), want_doc=False):
                        raise ValueError('bad snapshot path')
                return self._json({
                    'docs': [{'path': p, 'data': store.get(p)} for p in docs],
                    'collections': [{'path': item['path'], 'docs': store.list(item['path'], item.get('where'), int(item.get('limit') or 0))}
                                    for item in collections],
                })

            if path == '/api/set':
                p, data = body.get('path', ''), body.get('data')
                if not valid_path(p) or not isinstance(data, dict):
                    raise ValueError('bad document path or body')
                return self._json({'rev': store.set(p, data)})

            if path == '/api/update':
                p, data = body.get('path', ''), body.get('data')
                if not valid_path(p) or not isinstance(data, dict):
                    raise ValueError('bad document path or body')
                try:
                    return self._json({'rev': store.update(p, data)})
                except KeyError as e:
                    return self._json({'error': 'invalid_argument', 'message': str(e)}, 409)

            if path == '/api/delete':
                p = body.get('path', '')
                if not valid_path(p):
                    raise ValueError('bad document path')
                return self._json({'deleted': store.delete(p)})

            if path == '/api/list':
                p = body.get('path', '')
                if not valid_path(p, want_doc=False):
                    raise ValueError('bad collection path')
                rows = store.list(p, body.get('where'), int(body.get('limit') or 0))
                return self._json({'docs': rows})

            if path == '/api/acquire':
                p = body.get('path', '')
                if not valid_path(p):
                    raise ValueError('bad document path')
                return self._json(store.acquire(p, str(body.get('holder') or ''), body.get('ttlMs')))

            return self._json({'error': 'not_found'}, 404)
        except ValueError as e:
            return self._json({'error': 'invalid_argument', 'message': str(e)}, 400)
        except Exception as e:                                   # 予期しない失敗も JSON で返す
            return self._json({'error': 'unavailable', 'message': str(e)}, 500)

    # --- SSE ---
    def _events(self):
        store = self.server.store
        q = store.subscribe()
        self.send_response(200)
        self.send_header('Content-Type', 'text/event-stream; charset=utf-8')
        self.send_header('Cache-Control', 'no-cache, no-transform')
        self.send_header('Connection', 'keep-alive')
        self.send_header('X-Accel-Buffering', 'no')             # nginx 越しでもバッファさせない
        self._cors()
        self.end_headers()
        try:
            self.wfile.write(b'retry: 2000\n\n')
            self.wfile.write(('event: hello\ndata: %s\n\n' % json.dumps({'rev': store.rev})).encode('utf-8'))
            self.wfile.flush()
            last_ping = time.time()
            while True:
                try:
                    ev = q.get(timeout=1.0)
                    self.wfile.write(('data: %s\n\n' % json.dumps(ev, ensure_ascii=False)).encode('utf-8'))
                    self.wfile.flush()
                except queue.Empty:
                    if time.time() - last_ping > SSE_KEEPALIVE_SEC:
                        self.wfile.write(b': keepalive\n\n')
                        self.wfile.flush()
                        last_ping = time.time()
        except (BrokenPipeError, ConnectionResetError, OSError):
            pass
        finally:
            store.unsubscribe(q)

    # --- 静的配信 ---
    def _static(self, path):
        root = self.server.web_root
        rel = path.lstrip('/') or 'index.html'
        if rel.endswith('/'):
            rel += 'index.html'
        full = os.path.normpath(os.path.join(root, rel))
        if not full.startswith(os.path.normpath(root)) or not os.path.isfile(full):
            full = os.path.join(root, 'index.html')
            if not os.path.isfile(full):
                return self._json({'error': 'not_found'}, 404)
        ctype = mimetypes.guess_type(full)[0] or 'application/octet-stream'
        if ctype.startswith('text/') or ctype in ('application/javascript', 'application/json'):
            ctype += '; charset=utf-8'
        with open(full, 'rb') as f:
            data = f.read()
        self.send_response(200)
        self.send_header('Content-Type', ctype)
        self.send_header('Content-Length', str(len(data)))
        self.send_header('Cache-Control', 'no-cache')
        self.end_headers()
        self.wfile.write(data)


class Server(ThreadingHTTPServer):
    daemon_threads = True
    allow_reuse_address = True


def background(store):
    last_sweep = 0.0
    while True:
        time.sleep(SAVE_DEBOUNCE_SEC)
        try:
            store.save_if_dirty()
            if time.time() - last_sweep > 600:
                last_sweep = time.time()
                store.sweep()
        except Exception as e:
            print('[bg]', e)


def lan_addresses(port):
    """同じLANの人に配るURLを推測して並べる。"""
    import socket
    urls = []
    seen = set()
    try:
        s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        s.connect(('8.8.8.8', 80))          # 実際には送信しない。既定経路のIPを知るため
        ip = s.getsockname()[0]
        s.close()
        seen.add(ip)
        urls.append(ip)
    except Exception:
        pass
    try:
        for info in socket.getaddrinfo(socket.gethostname(), None, socket.AF_INET):
            ip = info[4][0]
            if ip.startswith('127.') or ip in seen:
                continue
            seen.add(ip)
            urls.append(ip)
    except Exception:
        pass
    return ['http://%s:%d/' % (ip, port) for ip in urls]


def main():
    # Windows のコンソール既定は cp932 のため、日本語や記号で落ちないようにする
    for stream in (sys.stdout, sys.stderr):
        try:
            stream.reconfigure(encoding='utf-8', errors='replace')
        except Exception:
            pass
    here = os.path.dirname(os.path.abspath(__file__))
    ap = argparse.ArgumentParser(description='World Tap backend')
    ap.add_argument('--host', default='0.0.0.0')
    ap.add_argument('--port', type=int, default=int(os.environ.get('PORT', 8000)))
    ap.add_argument('--root', default=os.path.dirname(here), help='index.html があるディレクトリ')
    ap.add_argument('--data', default=os.path.join(here, 'data', 'store.json'))
    ap.add_argument('--verbose', action='store_true')
    args = ap.parse_args()

    store = Store(args.data)
    httpd = Server((args.host, args.port), Handler)
    httpd.store = store
    httpd.web_root = os.path.abspath(args.root)
    httpd.verbose = args.verbose
    threading.Thread(target=background, args=(store,), daemon=True).start()

    print('=' * 52)
    print(' WORLD TAP  -  LAN サーバー起動')
    print('=' * 52)
    print(' このPC        : http://localhost:%d/' % args.port)
    for u in lan_addresses(args.port):
        print(' 同じWi-Fiから : %s   ← これを全員に伝える' % u)
    print(' 保存先        : %s (%d ドキュメント)' % (args.data, len(store.docs)))
    print(' 止めるには Ctrl+C')
    print('=' * 52)
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        print('\nstopping...')
    finally:
        store.save_if_dirty()
        httpd.server_close()


if __name__ == '__main__':
    main()
