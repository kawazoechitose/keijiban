/* =========================================================
   掲示板ページの動き
   1. 掲示物を Supabase から読み込む
   2. 大きさと位置をランダムに決めて重ねて並べる
   3. 拡大表示
   4. 申請書
   5. 確認用スライダー（#kanri）
   ========================================================= */

const $ = (id) => document.getElementById(id);

/* ---------- 数値 ---------- */
const BOARD_IMAGE_MAX = 1000;  // 一覧の画像の最大幅（px）
// 大きさ・位置の決め方の数値は common.js にある

let POSTS = [];
let LINKS = [];
let REFS = [];       // 関連する情報（URL）
let REF_POSTS = [];  // URL とつながる掲示物の組
const placed = [];


/* ---------- 1. 読み込み ---------- */
async function loadPosts() {
  const { data, error } = await sb.from("posts").select("*").order("posted_at", { ascending: true });
  if (error) {
    $("note").hidden = false;
    $("note").textContent = "掲示物を読み込めませんでした（" + error.message + "）";
    return;
  }
  POSTS = data.map((p) => ({ ...p, width_mm: p.width_mm || 210, height_mm: p.height_mm || 297 }));
  const res = await sb.from("links").select("a,b");   // 手動でつないだ組（まだ準備していなければ空のまま）
  LINKS = res.error ? [] : res.data;
  const r1 = await sb.from("refs").select("*");
  const r2 = await sb.from("ref_posts").select("ref_id,post_id");
  REFS = r1.error ? [] : r1.data;
  REF_POSTS = r2.error ? [] : r2.data;
  buildBoard();
}


/* ---------- 2. 並べる ---------- */
// 位置は掲示した時に決めて保存してある。まだ位置がない掲示物（管理ページを開く前に掲示されたもの）だけ、
// この画面でだけ仮の位置を決める（保存はしない。管理ページを開くと保存される）

function buildBoard() {
  const board = $("board");
  board.textContent = "";
  placed.length = 0;
  if (!POSTS.length) {
    $("note").hidden = false;
    $("note").textContent = "現在、掲示物はありません。";
    return;
  }
  const list = POSTS.map((p) => ({ ...p }));
  list.forEach((p, i) => { if (p.pos_width == null) Object.assign(p, choosePosition(list, i)); });
  POSTS.forEach((post, i) => {
    const pos = list[i];
    const box = document.createElement("button");
    box.type = "button";
    box.className = "post";
    box.dataset.id = post.id;
    box.setAttribute("aria-label", (post.title || "掲示物") + " を拡大");
    box.style.left = pos.pos_left * 100 + "%";
    box.style.top = pos.pos_top * 100 + "%";
    box.style.width = pos.pos_width * 100 + "%";
    box.style.aspectRatio = post.width_mm + " / " + post.height_mm;
    box.style.zIndex = (i + 1) * 2;   // 新しいものほど上（2, 4, 6…。間の奇数は線に使う）
    const canvas = document.createElement("canvas");
    box.appendChild(canvas);
    board.appendChild(box);
    drawFaded(canvas, post, BOARD_IMAGE_MAX).catch((e) => console.error(e.message));
    placed.push({ canvas, post });
    box.addEventListener("click", () => openViewer(post));
  });
  LAST_LIST = list;
  placeRefs(list);
  drawLinks(list);
}

// 関連する情報（URL）を、つながっている掲示物のすぐ近くに文字として置く。押すとそのサイトが別のタブで開く
// 位置は札ごとに決まっていて、開くたびに変わらない。掲示物の位置を決め直したときも、札はその掲示物について行く
function placeRefs(list) {
  const byId = {};
  list.forEach((p) => { byId[p.id] = p; });
  REFS.forEach((r) => {
    const link = REF_POSTS.find((x) => x.ref_id === r.id && byId[x.post_id]);   // つながっている最初の掲示物
    const pos = link ? refPosNear(byId[link.post_id], String(r.id)) : r;
    const a = document.createElement("a");
    a.className = "ref";
    a.href = r.url; a.target = "_blank"; a.rel = "noopener noreferrer";
    a.textContent = r.label || r.url;
    a.style.left = (pos.pos_left ?? 0.05) * 100 + "%";
    a.style.top = (pos.pos_top ?? 0.05) * 100 + "%";
    a.dataset.ref = r.id;
    $("board").appendChild(a);
  });
}


/* ---------- 関連付けの線 ----------
   ・URL の札とその掲示物：いつも表示
   ・それ以外の関連付け：「同じ掲示板」「同じ撮影時期」「関連するポスター（自分でつないだもの）」
     「同じ撮影場所」「同じ見出し」のうち、開くたびにランダムに1種類を選び、
     さらにその中の1つのまとまり（1つの掲示板、1つの撮影時期など）だけを線でつなぐ
   ・線の形は種類ごとに決まっている（common.js の LINE_KIND）
     （同じ仲間が3枚以上あるときは、近いもの同士を順に結んで1本の木の形にする） */
const AUTO_KEYS = ["photo_group", "shot", "manual", "place", "title"];

function drawLinks(list) {
  // 掲示物の中心（掲示面に対する割合）
  const center = {}, rects = {};
  list.forEach((p) => {
    const hFrac = p.pos_width * (p.height_mm / p.width_mm) / BOARD_RATIO;
    center[p.id] = [p.pos_left + p.pos_width / 2, p.pos_top + hFrac / 2];
    rects[p.id] = [p.pos_left, p.pos_top, p.pos_width, hFrac];
  });
  const pairs = [];

  // URL の文字の中心（置いた後の実際の大きさから計算する）
  const board = $("board");
  board.querySelectorAll(".ref").forEach((el) => {
    center["ref:" + el.dataset.ref] = [
      (el.offsetLeft + el.offsetWidth / 2) / board.clientWidth,
      (el.offsetTop + el.offsetHeight / 2) / board.clientHeight,
    ];
  });
  REF_POSTS.forEach((x) => { if (center["ref:" + x.ref_id] && center[x.post_id]) pairs.push(["ref:" + x.ref_id, x.post_id, "ref"]); });

  // 関連付け：線が引ける種類（仲間が2枚以上いるもの）を数える
  const groupsOf = (key) => {
    const g = {};
    list.forEach((p) => {
      let v = p[key];
      if (key === "title" && v) v = v.replace(/\s+/g, "");   // 見出しは空白の違いを無視して比べる
      if (v) (g[v] = g[v] || []).push(p.id);
    });
    return Object.values(g).filter((ids) => ids.length >= 2);
  };
  // 自分でつないだ組は、線でつながっているまとまりごとに分ける（A–B と B–C は1つのまとまり）
  const manualGroups = () => {
    const links = LINKS.filter((l) => center[l.a] && center[l.b]);
    const parent = {};
    const find = (x) => (parent[x] === undefined || parent[x] === x ? (parent[x] = x) : (parent[x] = find(parent[x])));
    links.forEach((l) => { parent[find(l.a)] = find(l.b); });
    const g = {};
    links.forEach((l) => { const r = find(l.a); (g[r] = g[r] || []).push([l.a, l.b, "manual"]); });
    return Object.values(g);
  };
  // 種類ごとの「まとまり」の一覧。1つのまとまり = 1つの掲示板・1つの撮影時期・1つの見出し など
  const groupsFor = (key) => key === "manual" ? manualGroups()
    : groupsOf(key).map((ids) => nearestTree(ids, center).map(([a, b]) => [a, b, key]));
  // 開くたびに、種類を1つ選び、さらにその中のまとまりを1つだけ選んで線を引く
  const groupPairs = [];
  const candidates = AUTO_KEYS.filter((k) => groupsFor(k).length);
  if (candidates.length) {
    const key = candidates[Math.floor(Math.random() * candidates.length)];
    const groups = groupsFor(key);
    groupPairs.push(...groups[Math.floor(Math.random() * groups.length)]);
  }

  // 掲示物の高さ（古い順に 2, 4, 6…）。URL の札は一番上にあるので、相手の掲示物の高さで決まる
  const z = {};
  list.forEach((p, i) => { z[p.id] = (i + 1) * 2; });
  const zOf = (id) => (id in z ? z[id] : 1e6);
  if (pairs.length) drawLineLayers(board, pairs, center, zOf, rects);
  // 選んだまとまりの線（強調の実験で前面に出すため、どの線かを覚えておく）
  const before = board.querySelectorAll(".links").length;
  if (groupPairs.length) drawLineLayers(board, groupPairs, center, zOf, rects);
  [...board.querySelectorAll(".links")].slice(before).forEach((svg) => svg.classList.add("group-line"));
  LINKED_IDS = new Set(groupPairs.flatMap(([a, b]) => [a, b]));
  applyHighlight();
}

/* ---------- つながっている掲示物の強調（実験。管理者の画面でだけ切り替えられる） ----------
   none：強調しない　outline：つながっている掲示物に白い輪郭　front：つながっている掲示物と線を一番前に出す
   dim：つながっていない掲示物を薄くする */
let LINKED_IDS = new Set();
let LAST_LIST = [];                 // 位置を決めた後の掲示物の一覧（線を引き直すときに使う）
const currentList = () => LAST_LIST;
let HIGHLIGHT = "none";
function applyHighlight() {
  const board = $("board");
  board.dataset.hl = HIGHLIGHT;
  board.querySelectorAll(".post").forEach((box) => {
    const on = LINKED_IDS.has(box.dataset.id);
    box.classList.toggle("linked", on);
    if (!box.dataset.z) box.dataset.z = box.style.zIndex;          // 元の高さを覚えておく
    box.style.zIndex = HIGHLIGHT === "front" && on ? 90000 + Number(box.dataset.z) : box.dataset.z;
  });
  board.querySelectorAll(".group-line").forEach((svg) => {
    if (!svg.dataset.z) svg.dataset.z = svg.style.zIndex;
    svg.style.zIndex = HIGHLIGHT === "front" ? 90000 + Number(svg.dataset.z) : svg.dataset.z;
  });
}

// 近いもの同士を順に結んで、全員がつながる最短の組み合わせを作る
function nearestTree(ids, center) {
  const done = [ids[0]], rest = ids.slice(1), edges = [];
  const d = (a, b) => Math.hypot(center[a][0] - center[b][0], (center[a][1] - center[b][1]) * BOARD_RATIO);
  while (rest.length) {
    let best = null;
    done.forEach((a) => rest.forEach((b, j) => { const v = d(a, b); if (!best || v < best.v) best = { a, b, j, v }; }));
    edges.push([best.a, best.b]);
    done.push(best.b);
    rest.splice(best.j, 1);
  }
  return edges;
}

function redrawAll() {
  placed.forEach(({ canvas, post }) => drawFaded(canvas, post, BOARD_IMAGE_MAX).catch(() => {}));
  if (!$("viewer").hidden && viewingPost) openViewer(viewingPost);
}


/* ---------- 3. 拡大表示 ---------- */
let viewingPost = null;

function openViewer(post) {
  viewingPost = post;
  $("viewer-days").textContent = "掲示から" + Math.floor(daysSince(post.posted_at) + (post.extra_days || 0)) + "日";
  drawFaded($("viewer-canvas"), post, 1400).catch((e) => console.error(e.message));
  const info = $("viewer-info");
  info.textContent = "";
  const rows = [
    ["見出し", post.title],
    ["掲示許可", "許可済み（" + fmtDate(post.posted_at) + "）"],
    ["大きさ", post.size_label],   // 申請された掲示物だけ（A4 など）。写真は大きさを持たない
    ["撮影場所", post.place],
    ["撮影時期", post.shot],
    ["出典", post.source],
  ];
  rows.forEach(([k, v]) => {
    if (!v) return;
    const dt = document.createElement("dt"); dt.textContent = k;
    const dd = document.createElement("dd"); dd.textContent = v;
    info.append(dt, dd);
  });
  // 関連する情報：この掲示物とつながっている URL をリンクとして出す（別のタブで開く）
  const myRefs = REFS.filter((r) => REF_POSTS.some((x) => x.ref_id === r.id && x.post_id === post.id));
  if (myRefs.length) {
    const dt = document.createElement("dt"); dt.textContent = "関連する情報";
    const dd = document.createElement("dd");
    myRefs.forEach((r) => {
      const a = document.createElement("a");
      a.href = r.url; a.textContent = r.label || r.url; a.target = "_blank"; a.rel = "noopener noreferrer";
      a.style.display = "block"; a.style.color = "inherit";
      dd.append(a);
    });
    info.append(dt, dd);
  }
  $("viewer").hidden = false;
}


/* ---------- 4. 申請書 ----------
   文字で掲示物を作る申請はやめた。「掲示を申請する」は写真の投稿ページ（submit.html）を開く */


/* ---------- 5. 確認用スライダー ---------- */
let adminReady = false;
let isAdmin = false;   // 管理者としてログインしているか（showAdminLink で分かる）
function setupAdmin() {
  if (!isAdmin || location.hash !== "#kanri") return;
  openSlider();
}
function openSlider() {
  $("admin").hidden = false;
  $("kanri-toggle").classList.add("on");
  if (adminReady) return;
  adminReady = true;
  let waiting = false;
  $("age").addEventListener("input", () => {
    sliderDays = Number($("age").value);
    $("age-out").textContent = "+" + sliderDays + "日";
    if (waiting) return;
    waiting = true;
    requestAnimationFrame(() => { waiting = false; redrawAll(); });
  });
}


/* ---------- 共通の操作 ---------- */
document.querySelectorAll("[data-close]").forEach((b) =>
  b.addEventListener("click", () => { $(b.dataset.close).hidden = true; }));
document.querySelectorAll(".scrim").forEach((s) =>
  s.addEventListener("click", (e) => { if (e.target === s) s.hidden = true; }));
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") document.querySelectorAll(".scrim").forEach((s) => (s.hidden = true));
});

window.addEventListener("resize", () => drawTitle($("title")));
window.addEventListener("hashchange", setupAdmin);
// 「ランダムに褪せさせる」：掲示物ごとに 0〜RANDOM_FADE_MAX_DAYS 日のどれかを足して表示する（表示だけ。保存しない）
// 押すたびに振り直す。スライダーの日数はその上にさらに足される
// 下にある掲示物ほど多くの日数を足す（一番下が一番褪せ、一番上はほとんど褪せない）。
// そのうえで、1枚ずつ少しランダムにばらつかせる
const RANDOM_FADE_MAX_DAYS = 400;   // 一番下の掲示物に足す日数のおおよその上限
const RANDOM_FADE_BIAS = 2;         // 大きいほど、上の方の掲示物が褪せにくくなる（1 で重なり順に均等）
const RANDOM_FADE_JITTER = 0.4;     // ばらつきの大きさ（0 でばらつきなし。0.4 なら ±40%）
$("rand-fade").addEventListener("click", () => {
  const n = POSTS.length;
  // POSTS は古い順＝下から上の順に並んでいる
  POSTS.forEach((p, i) => {
    const depth = n > 1 ? (n - 1 - i) / (n - 1) : 0;   // 一番下 1 〜 一番上 0
    const jitter = 1 + (Math.random() * 2 - 1) * RANDOM_FADE_JITTER;
    p.extra_days = Math.max(0, Math.pow(depth, RANDOM_FADE_BIAS) * RANDOM_FADE_MAX_DAYS * jitter);
  });
  $("rand-fade").textContent = "ランダムに振り直す";
  $("rand-reset").hidden = false;
  redrawAll();
});
function clearRandomFade() {
  POSTS.forEach((p) => { delete p.extra_days; });
  $("rand-fade").textContent = "ランダムに褪せさせる";
  $("rand-reset").hidden = true;
}
$("rand-reset").addEventListener("click", () => { clearRandomFade(); redrawAll(); });

// 「経過日数」ボタン：スライダーを出す・しまう。しまうときは表示を今日の状態に戻す
$("kanri-toggle").addEventListener("click", () => {
  if ($("admin").hidden) { openSlider(); return; }
  $("admin").hidden = true;
  $("kanri-toggle").classList.remove("on");
  if (location.hash === "#kanri") history.replaceState(null, "", location.pathname + location.search);
  sliderDays = 0; $("age").value = 0; $("age-out").textContent = "+0日";
  clearRandomFade();
  redrawAll();
});


/* ---------- 管理ページへのボタン ----------
   このブラウザで管理ページにログインしたことがあり、その人が管理者として登録されている場合だけ表示する */
async function showAdminLink() {
  const { data } = await sb.auth.getSession();
  const user = data && data.session && data.session.user;
  if (!user) return;
  const res = await sb.from("admins").select("user_id").eq("user_id", user.id);
  if (res.data && res.data.length) {
    $("admin-link").hidden = false;
    $("kanri-toggle").hidden = false;
    isAdmin = true;
    setupAdmin();   // 確認用スライダーは管理者にだけ出す
  }
}


/* ---------- はじめに実行 ---------- */
drawTitle($("title"));
if (document.fonts) document.fonts.ready.then(() => drawTitle($("title")));
setupAdmin();
loadPosts();
showAdminLink();

// 実験用の切り替え（管理者のスライダーの帯の中）
$("hl").addEventListener("change", () => {
  HIGHLIGHT = $("hl").value;
  ["dim-label", "dim", "dim-out"].forEach((id) => { $(id).hidden = HIGHLIGHT !== "dim"; });   // 「ほかを薄く」のときだけ薄さを出す
  applyHighlight();
});
// 薄さ：0% = 薄くしない、100% = 見えなくなる
function applyDim() {
  const v = Number($("dim").value);
  $("dim-out").textContent = v + "%";
  $("board").style.setProperty("--dim-opacity", String(1 - v / 100));
}
$("dim").addEventListener("input", applyDim);
applyDim();
$("relink").addEventListener("click", () => {
  $("board").querySelectorAll(".links").forEach((e) => e.remove());
  drawLinks(currentList());
});
