// 出題エンティティ master
// 上級プール = IOC の 206 NOC（国連加盟193 + 非国連加盟13）を、ゲーム上の「国・地域」単位として扱う。
// 非国連加盟13: 台湾/香港/パレスチナ/コソボ/クック諸島/アルバ/バミューダ/英領ヴァージン諸島/
//               ケイマン諸島/プエルトリコ/米領ヴァージン諸島/アメリカ領サモア/グアム
const UN_AFRICA = ['DZA','AGO','BEN','BWA','BFA','BDI','CPV','CMR','CAF','TCD','COM','COG','COD','CIV','DJI','EGY','GNQ','ERI','SWZ','ETH','GAB','GMB','GHA','GIN','GNB','KEN','LSO','LBR','LBY','MDG','MWI','MLI','MRT','MUS','MAR','MOZ','NAM','NER','NGA','RWA','STP','SEN','SYC','SLE','SOM','ZAF','SSD','SDN','TZA','TGO','TUN','UGA','ZMB','ZWE'];
const UN_ASIA = ['AFG','ARM','AZE','BHR','BGD','BTN','BRN','KHM','CHN','CYP','GEO','IND','IDN','IRN','IRQ','ISR','JPN','JOR','KAZ','KWT','KGZ','LAO','LBN','MYS','MDV','MNG','MMR','NPL','PRK','OMN','PAK','PHL','QAT','SAU','SGP','KOR','LKA','SYR','TJK','THA','TLS','TUR','TKM','ARE','UZB','VNM','YEM'];
const UN_EUROPE = ['ALB','AND','AUT','BLR','BEL','BIH','BGR','HRV','CZE','DNK','EST','FIN','FRA','DEU','GRC','HUN','ISL','IRL','ITA','LVA','LIE','LTU','LUX','MLT','MDA','MCO','MNE','NLD','MKD','NOR','POL','PRT','ROU','RUS','SMR','SRB','SVK','SVN','ESP','SWE','CHE','UKR','GBR'];
const UN_AMERICAS = ['ATG','ARG','BHS','BRB','BLZ','BOL','BRA','CAN','CHL','COL','CRI','CUB','DMA','DOM','ECU','SLV','GRD','GTM','GUY','HTI','HND','JAM','MEX','NIC','PAN','PRY','PER','KNA','LCA','VCT','SUR','TTO','USA','URY','VEN'];
const UN_OCEANIA = ['AUS','FJI','KIR','MHL','FSM','NRU','NZL','PLW','PNG','WSM','SLB','TON','TUV','VUT'];
const UN_MEMBERS = [...UN_AFRICA,...UN_ASIA,...UN_EUROPE,...UN_AMERICAS,...UN_OCEANIA];
const NON_UN_NOC = ['TWN','HKG','PSE','KOS','COK','ABW','BMU','VGB','CYM','PRI','VIR','ASM','GUM'];
const HARD_POOL = [...UN_MEMBERS,...NON_UN_NOC];

// 初級: G20 のうち「国」19（EU / AU は国ではないため除外）
const G20 = ['ARG','AUS','BRA','CAN','CHN','FRA','DEU','IND','IDN','ITA','JPN','MEX','RUS','SAU','ZAF','KOR','TUR','GBR','USA'];
// OECD 加盟38か国（2026-09 時点。直近の加盟は コスタリカ 2021-05。
//  ブラジル/インドネシア等は加盟交渉中で未加盟のため含めない）
const OECD = ['AUS','AUT','BEL','CAN','CHL','COL','CRI','CZE','DNK','EST','FIN','FRA','DEU','GRC','HUN','ISL','IRL','ISR','ITA','JPN','KOR','LVA','LTU','LUX','MEX','NLD','NZL','NOR','POL','PRT','SVK','SVN','ESP','SWE','CHE','TUR','GBR','USA'];
const MEDIUM_POOL = Array.from(new Set([...G20,...OECD]));

// 特別問題セット: リクエストされた27か国・地域を、この順番で収録する。
// 表示名は build-master.js が生成する entities の日本語名を利用する。
const SPECIAL_POOL = [
  'PAK','KEN','UZB','PER','MAR','SAU','CHL','ARE','FJI',
  'ARG','COL','ECU','ZAF','PHL','LKA','CRI','GTM','KWT',
  'QAT','OMN','BHR','AUS','NZL','HKG','SGP','TWN','JPN'
];

module.exports = {
  UN_MEMBERS, NON_UN_NOC, HARD_POOL, G20, OECD, MEDIUM_POOL,
  SPECIAL_POOL, EASY_POOL: G20
};
