/*
 * World Tap — Sites backend
 *
 * This is the Cloudflare Worker equivalent of server/server.py.  The browser
 * already speaks a small document-store API, so the hosted version keeps that
 * contract and stores each document as JSON in D1.  A short-lived event log is
 * used to back the existing EventSource/SSE subscription path.
 */

const MAX_DOC_BYTES = 256 * 1024;
const MAX_DOCS = 20000;
const MAX_SEGMENTS = 16;
const MAX_PATH_BYTES = 1000;
const ROOM_TTL_MS = 24 * 60 * 60 * 1000;
const EVENT_KEEP = 5000;
const ANSWER_PATH_RE = /^games\/[^/]+\/answers\/[^/]+$/;
const SSE_FLUSH_PADDING = ' '.repeat(2048);
const SEGMENT_RE = /^[A-Za-z0-9_.~:@+-]{1,200}$/;
const encoder = new TextEncoder();

class ApiError extends Error {
  constructor(code, message, status = 400) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function validPath(path, wantDoc = true) {
  if (typeof path !== 'string' || !path || encoder.encode(path).byteLength > MAX_PATH_BYTES) return false;
  const segments = path.split('/');
  if (segments.length < 1 || segments.length > MAX_SEGMENTS) return false;
  if (segments.some((segment) => segment === '.' || segment === '..' || !SEGMENT_RE.test(segment))) return false;
  return wantDoc ? segments.length % 2 === 0 : segments.length % 2 === 1;
}

function jsonSize(value) {
  return encoder.encode(JSON.stringify(value)).byteLength;
}

function deepMerge(base, patch) {
  const output = { ...base };
  for (const [key, value] of Object.entries(patch)) {
    if (isRecord(value) && isRecord(output[key])) output[key] = deepMerge(output[key], value);
    else output[key] = value;
  }
  return output;
}

function jsonResponse(value, status = 200) {
  return new Response(JSON.stringify(value), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Headers': 'content-type',
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    },
  });
}

function errorResponse(error) {
  if (error instanceof ApiError) return jsonResponse({ error: error.code, message: error.message }, error.status);
  console.error('[world-tap]', error);
  return jsonResponse({ error: 'unavailable', message: '一時的にサーバーを利用できません' }, 500);
}

function dbOf(env) {
  if (!env.DB || typeof env.DB.prepare !== 'function') {
    throw new ApiError('unavailable', '共有ストレージが設定されていません', 503);
  }
  return env.DB;
}

async function readJson(request) {
  const length = Number(request.headers.get('content-length') || 0);
  if (length > MAX_DOC_BYTES + 4096) throw new ApiError('invalid_argument', 'body too large');
  const text = await request.text();
  if (encoder.encode(text).byteLength > MAX_DOC_BYTES + 4096) throw new ApiError('invalid_argument', 'body too large');
  if (!text) return {};
  try {
    return JSON.parse(text);
  } catch {
    throw new ApiError('invalid_argument', 'invalid JSON');
  }
}

async function getDocument(db, path) {
  const row = await db.prepare('SELECT data FROM documents WHERE path = ?1').bind(path).first();
  if (!row) return null;
  try {
    return JSON.parse(row.data);
  } catch {
    throw new ApiError('unavailable', 'stored document is invalid', 500);
  }
}

async function currentRevision(db) {
  const row = await db.prepare('SELECT COALESCE(MAX(id), 0) AS rev FROM events').first();
  return Number(row?.rev || 0);
}

function eventStatements(db, path, data, now, emit = true) {
  if (!emit) return [];
  return [
    db.prepare('INSERT INTO events (path, data, created_at) VALUES (?1, ?2, ?3)')
      .bind(path, data === null ? null : JSON.stringify(data), now),
    db.prepare('DELETE FROM events WHERE id < (SELECT COALESCE(MAX(id), 0) - ?1 FROM events)')
      .bind(EVENT_KEEP),
  ];
}

async function setDocument(db, path, data, { checkCapacity = true, emitEvent = true } = {}) {
  if (!isRecord(data)) throw new ApiError('invalid_argument', 'document body must be an object');
  if (jsonSize(data) > MAX_DOC_BYTES) throw new ApiError('invalid_argument', 'document too large');
  if (checkCapacity) {
    const existing = await db.prepare('SELECT 1 AS present FROM documents WHERE path = ?1').bind(path).first();
    if (!existing) {
      const count = await db.prepare('SELECT COUNT(*) AS count FROM documents').first();
      if (Number(count?.count || 0) >= MAX_DOCS) throw new ApiError('unavailable', 'store is full', 503);
    }
  }
  const now = Date.now();
  await db.batch([
    db.prepare(`
      INSERT INTO documents (path, data, updated_at) VALUES (?1, ?2, ?3)
      ON CONFLICT(path) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at
    `).bind(path, JSON.stringify(data), now),
    ...eventStatements(db, path, data, now, emitEvent),
  ]);
}

async function updateDocument(db, path, patch) {
  if (!isRecord(patch)) throw new ApiError('invalid_argument', 'document body must be an object');
  const current = await getDocument(db, path);
  if (!current) throw new ApiError('invalid_argument', 'document does not exist', 409);
  // 存在確認は直前の getDocument で済んでいる。ホストのフェーズ更新や
  // heartbeat で同じD1確認をもう一度行わない。
  await setDocument(db, path, deepMerge(current, patch), { checkCapacity: false });
}

async function deleteDocument(db, path) {
  const current = await db.prepare('SELECT 1 AS present FROM documents WHERE path = ?1').bind(path).first();
  await db.prepare('DELETE FROM leases WHERE path = ?1').bind(path).run();
  if (!current) return false;
  const now = Date.now();
  await db.batch([
    db.prepare('DELETE FROM documents WHERE path = ?1').bind(path),
    ...eventStatements(db, path, null, now),
  ]);
  return true;
}

async function leaveRoom(db, roomId, pid, hostHash) {
  const roomPath = `rooms/${roomId}`;
  const partPath = `${roomPath}/participants/${pid}`;
  const participant = await getDocument(db, partPath);
  if (!participant) return { left: false, hostReleased: false, gameReset: false };

  const room = await getDocument(db, roomPath);
  const isHost = Boolean(
    room && hostHash && room.hostHash === hostHash
      && (room.hostPid === pid || (!room.hostPid && participant.host))
  );
  const now = Date.now();
  const statements = [
    db.prepare('DELETE FROM documents WHERE path = ?1').bind(partPath),
    db.prepare('DELETE FROM leases WHERE path = ?1').bind(partPath),
    ...eventStatements(db, partPath, null, now),
  ];
  const oldGid = isHost && room ? room.gameId : null;

  if (isHost) {
    const nextRoom = {
      ...room,
      hostPid: null,
      hostHash: null,
      hostEpoch: Number(room.hostEpoch || 0) + 1,
      phase: 'LOBBY',
      gameId: null,
      qIndex: 0,
      questionStartsAt: null,
      deadlineAt: null,
      phaseRev: Number(room.phaseRev || 0) + 1,
      updatedAt: now,
      lastActiveAt: now,
      hostGoneAt: now,
    };
    statements.push(
      db.prepare('UPDATE documents SET data = ?1, updated_at = ?2 WHERE path = ?3')
        .bind(JSON.stringify(nextRoom), now, roomPath),
      ...eventStatements(db, roomPath, nextRoom, now),
    );
    if (oldGid) {
      const gamePrefix = `games/${oldGid}`;
      statements.push(
        db.prepare('DELETE FROM documents WHERE path = ?1 OR path LIKE ?2')
          .bind(gamePrefix, `${gamePrefix}/%`),
        db.prepare('DELETE FROM leases WHERE path = ?1 OR path LIKE ?2')
          .bind(gamePrefix, `${gamePrefix}/%`),
      );
    }
  }
  await db.batch(statements);
  return { left: true, hostReleased: isHost, gameReset: Boolean(oldGid) };
}

function compareValue(actual, operator, expected) {
  try {
    if (operator === '==') return actual === expected;
    if (operator === '!=') return actual !== expected;
    if (operator === '<') return actual !== null && actual !== undefined && actual < expected;
    if (operator === '<=') return actual !== null && actual !== undefined && actual <= expected;
    if (operator === '>') return actual !== null && actual !== undefined && actual > expected;
    if (operator === '>=') return actual !== null && actual !== undefined && actual >= expected;
  } catch {
    return false;
  }
  return true;
}

function matchesWhere(document, where) {
  if (!Array.isArray(where)) return true;
  return where.every((clause) => {
    if (!Array.isArray(clause) || clause.length < 3) return false;
    return compareValue(document[clause[0]], clause[1], clause[2]);
  });
}

async function listDocuments(db, prefix, where, limit) {
  const params = [`${prefix}/%`, `${prefix}/%/%`];
  let sql = `
    SELECT path, data FROM documents
    WHERE path LIKE ?1 AND path NOT LIKE ?2
    ORDER BY path
  `;
  const safeLimit = Number.isFinite(limit) && limit > 0 ? Math.min(Math.floor(limit), 5000) : 0;
  if (safeLimit) {
    sql += ' LIMIT ?3';
    params.push(safeLimit);
  }
  const result = await db.prepare(sql).bind(...params).all();
  const rows = [];
  for (const row of result.results || []) {
    try {
      const document = JSON.parse(row.data);
      document.__id = row.path.slice(prefix.length + 1);
      if (matchesWhere(document, where)) rows.push(document);
    } catch {
      throw new ApiError('unavailable', 'stored document is invalid', 500);
    }
  }
  return safeLimit ? rows.slice(0, safeLimit) : rows;
}

async function snapshotDocuments(db, docs, collections) {
  if (!docs.length && !collections.length) return { docs: [], collections: [] };
  const statements = docs.map((path) =>
    db.prepare('SELECT data FROM documents WHERE path = ?1').bind(path)
  );
  collections.forEach((item) => {
    statements.push(db.prepare(`
      SELECT path, data FROM documents
      WHERE path LIKE ?1 AND path NOT LIKE ?2
      ORDER BY path
    `).bind(`${item.path}/%`, `${item.path}/%/%`));
  });
  const results = await db.batch(statements);
  let index = 0;
  const docData = docs.map(() => {
    const row = results[index++]?.results?.[0];
    if (!row) return null;
    try { return JSON.parse(row.data); }
    catch { throw new ApiError('unavailable', 'stored document is invalid', 500); }
  });
  const collectionData = collections.map((item) => {
    const result = results[index++];
    const rows = [];
    for (const row of result?.results || []) {
      try {
        const document = JSON.parse(row.data);
        document.__id = row.path.slice(item.path.length + 1);
        if (matchesWhere(document, item.where)) rows.push(document);
      } catch {
        throw new ApiError('unavailable', 'stored document is invalid', 500);
      }
    }
    const limit = Number(item.limit || 0);
    const safeLimit = Number.isFinite(limit) && limit > 0 ? Math.min(Math.floor(limit), 5000) : 0;
    return safeLimit ? rows.slice(0, safeLimit) : rows;
  });
  return { docs: docData, collections: collectionData };
}

async function acquireLease(db, path, holder, ttlMs) {
  const now = Date.now();
  const ttl = Math.max(1000, Math.min(600000, Number(ttlMs) || 30000));
  const expiresAt = now + ttl;
  const result = await db.prepare(`
    INSERT INTO leases (path, holder, expires_at) VALUES (?1, ?2, ?3)
    ON CONFLICT(path) DO UPDATE SET holder = excluded.holder, expires_at = excluded.expires_at
      WHERE leases.expires_at <= ?4 OR leases.holder = ?2
  `).bind(path, String(holder || ''), expiresAt, now).run();
  if (Number(result.meta?.changes || 0) > 0) return { acquired: true, expiresAt };
  const current = await db.prepare('SELECT expires_at AS expiresAt FROM leases WHERE path = ?1').bind(path).first();
  return { acquired: false, expiresAt: current?.expiresAt || null };
}

async function apiRequest(request, env) {
  const db = dbOf(env);
  const url = new URL(request.url);
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'content-type', 'Access-Control-Allow-Methods': 'GET, POST, OPTIONS' } });
  if (request.method === 'GET' && url.pathname === '/api/ping') {
    return jsonResponse({ ok: true, mode: 'hosted', rev: await currentRevision(db), time: Date.now() });
  }
  if (request.method !== 'POST') return jsonResponse({ error: 'not_found' }, 404);

  const body = await readJson(request);
  const path = body.path || '';
  if (url.pathname === '/api/leave') {
    const roomId = String(body.roomId || '').toUpperCase();
    const pid = String(body.pid || '');
    if (!/^[A-Z0-9]{4}$/.test(roomId) || !SEGMENT_RE.test(pid)) {
      throw new ApiError('invalid_argument', 'bad room or participant');
    }
    return jsonResponse(await leaveRoom(db, roomId, pid, body.hostHash));
  }
  if (url.pathname === '/api/snapshot') {
    const docs = Array.isArray(body.docs) ? body.docs : [];
    const collections = Array.isArray(body.collections) ? body.collections : [];
    if (docs.length + collections.length > 32) throw new ApiError('invalid_argument', 'too many subscriptions');
    if (docs.some((item) => !validPath(item)) || collections.some((item) => !isRecord(item) || !validPath(item.path, false))) {
      throw new ApiError('invalid_argument', 'bad snapshot path');
    }
    const snapshot = await snapshotDocuments(db, docs, collections);
    return jsonResponse({
      docs: docs.map((item, index) => ({ path: item, data: snapshot.docs[index] })),
      collections: collections.map((item, index) => ({ path: item.path, docs: snapshot.collections[index] })),
    });
  }
  if (url.pathname === '/api/get') {
    if (!validPath(path)) throw new ApiError('invalid_argument', 'bad document path');
    return jsonResponse({ data: await getDocument(db, path) });
  }
  if (url.pathname === '/api/set') {
    if (!validPath(path)) throw new ApiError('invalid_argument', 'bad document path');
    // 回答は10秒間に何度も更新されるため、存在確認・全体件数確認・
    // 書き込み後のrev確認を省いて、1回のD1 batchだけで処理する。
    // 途中経過は結果画面に不要なのでイベントを発生させず、確定回答だけを
    // SSEで配信する。途中経過自体はD1に保存されるため再入室時に復元できる。
    const isAnswer = ANSWER_PATH_RE.test(path);
    const isFinalAnswer = isRecord(body.data) && body.data.finalized === true;
    await setDocument(db, path, body.data, {
      checkCapacity: !isAnswer,
      emitEvent: !isAnswer || isFinalAnswer,
    });
    return jsonResponse({ ok: true });
  }
  if (url.pathname === '/api/update') {
    if (!validPath(path)) throw new ApiError('invalid_argument', 'bad document path');
    await updateDocument(db, path, body.data);
    return jsonResponse({ ok: true });
  }
  if (url.pathname === '/api/delete') {
    if (!validPath(path)) throw new ApiError('invalid_argument', 'bad document path');
    return jsonResponse({ deleted: await deleteDocument(db, path) });
  }
  if (url.pathname === '/api/list') {
    if (!validPath(path, false)) throw new ApiError('invalid_argument', 'bad collection path');
    return jsonResponse({ docs: await listDocuments(db, path, body.where, Number(body.limit || 0)) });
  }
  if (url.pathname === '/api/acquire') {
    if (!validPath(path)) throw new ApiError('invalid_argument', 'bad document path');
    return jsonResponse(await acquireLease(db, path, body.holder, body.ttlMs));
  }
  return jsonResponse({ error: 'not_found' }, 404);
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function eventsResponse(request, env) {
  const db = dbOf(env);
  const requestUrl = new URL(request.url);
  // EventSourceの再接続ではURLのsinceよりLast-Event-IDを優先する。
  // 初回接続だけクライアントが渡した現在位置を使い、同じURLでの再接続が
  // 毎回同じ過去イベントを再送し続けるのを防ぐ。
  const lastEventHeader = request.headers.get('Last-Event-ID');
  let lastId = Number(
    lastEventHeader !== null && lastEventHeader !== ''
      ? lastEventHeader
      : (requestUrl.searchParams.get('since') || 0),
  );
  if (!Number.isFinite(lastId) || lastId < 0) lastId = 0;
  let cancelled = false;
  const stream = new ReadableStream({
    start(controller) {
      (async () => {
        try {
          const rev = await currentRevision(db);
          // Sitesの公開エッジが小さいSSE先頭チャンクをバッファしないよう、
          // 接続直後に2KiBのコメントを送り、EventSourceをすぐopenさせる。
          controller.enqueue(encoder.encode(`: ${SSE_FLUSH_PADDING}\n\nretry: 2000\n\nevent: hello\ndata: ${JSON.stringify({ rev })}\n\n`));
          const deadline = Date.now() + 25000;
          while (!cancelled && !request.signal.aborted && Date.now() < deadline) {
            const result = await db.prepare(`
              SELECT id, path, data FROM events WHERE id > ?1 ORDER BY id LIMIT 100
            `).bind(lastId).all();
            const rows = result.results || [];
            if (rows.length) {
              for (const row of rows) {
                lastId = Number(row.id);
                const event = { rev: lastId, path: row.path, data: row.data === null ? null : JSON.parse(row.data) };
                controller.enqueue(encoder.encode(`id: ${lastId}\ndata: ${JSON.stringify(event)}\n\n`));
              }
            } else {
              controller.enqueue(encoder.encode(': keepalive\n\n'));
              // D1への到達に数百msかかっても、変更通知を1秒単位で
              // 待たせない。イベントがあるときは即座に次の取得へ進む。
              await delay(150);
            }
          }
        } catch (error) {
          if (!cancelled && !request.signal.aborted) console.error('[world-tap events]', error);
        } finally {
          if (!cancelled) {
            try { controller.close(); } catch { /* client disconnected */ }
          }
        }
      })();
    },
    cancel() { cancelled = true; },
  });
  return new Response(stream, {
    headers: {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      'Connection': 'keep-alive',
      'X-Accel-Buffering': 'no',
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Headers': 'content-type',
    },
  });
}

async function staticRequest(request, env) {
  if (env.ASSETS && typeof env.ASSETS.fetch === 'function') {
    const url = new URL(request.url);
    // The Sites asset binding is path-based; resolve the friendly root route
    // explicitly so a plain static index is served by every asset runtime.
    const assetRequest = url.pathname === '/'
      ? new Request(new URL('/index.html', request.url), request)
      : request;
    const response = await env.ASSETS.fetch(assetRequest);
    // Social crawlers expect an absolute OG image URL.  Derive it from the
    // trusted request origin at the edge rather than baking in a guessed host.
    if (request.method === 'GET' && url.pathname === '/' && response.ok) {
      const html = await response.text();
      const origin = new URL(request.url).origin;
      const rewritten = html.replaceAll('content="/og.png"', `content="${origin}/og.png"`);
      const headers = new Headers(response.headers);
      headers.delete('Content-Length');
      return new Response(rewritten, { status: response.status, headers });
    }
    return response;
  }
  return new Response('World Tap assets are not configured', { status: 503 });
}

export default {
  async fetch(request, env) {
    try {
      const url = new URL(request.url);
      if (url.pathname === '/api/events' && request.method === 'GET') return await eventsResponse(request, env);
      if (url.pathname.startsWith('/api/')) return await apiRequest(request, env);
      return await staticRequest(request, env);
    } catch (error) {
      return errorResponse(error);
    }
  },
};
