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
    box.addEventListener("click", (e) => { e.stopPropagation(); onPostClick(post); });
  });
  placeRefs(list);
  prepareLinks(list);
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
    a.classList.add("off");   // 最初は隠しておき、つながりを見るときだけ出す
    $("board").appendChild(a);
  });
}


/* ---------- つながりを見る ----------
   開いたときは線も URL の札も出さず、掲示物の積み重なりだけを見せる。
   ・掲示物を1回クリック：その掲示物とつながっている掲示物・線・札だけを残し、ほかを隠す
   ・同じ掲示物をもう一度クリック：別の要素（同じ掲示板・同じ撮影時期・関連するポスター・同じ撮影場所・同じ見出し・URL）に切り替える
     要素を一巡したら、全部見える状態に戻る
   ・掲示物のない青い部分をクリック：全部見える状態に戻る
   ・掲示物をダブルクリック：拡大表示（詳細）を開く
   線の形は要素ごとに決まっている（common.js の LINE_KIND）。
   同じ仲間が3枚以上あるときは、近いもの同士を順に結んで1本の木の形にする */
const LINK_KEYS = ["photo_group", "shot", "manual", "place", "title", "ref"];
const DOUBLE_CLICK_MS = 280;   // この時間内に2回押すとダブルクリック（詳細）とみなす

let LINK = null;    // 線を引くための情報：{ list, center, rects, zOf }
let FOCUS = null;   // 今見ているつながり：{ id, kinds: [{ key, pairs }], i }

// 掲示物の中心・範囲・重なりの高さを計算しておく
function prepareLinks(list) {
  const center = {}, rects = {}, z = {};
  list.forEach((p, i) => {
    const hFrac = p.pos_width * (p.height_mm / p.width_mm) / BOARD_RATIO;
    center[p.id] = [p.pos_left + p.pos_width / 2, p.pos_top + hFrac / 2];
    rects[p.id] = [p.pos_left, p.pos_top, p.pos_width, hFrac];
    z[p.id] = (i + 1) * 2;   // 古い順に 2, 4, 6…
  });
  LINK = { list, center, rects, zOf: (id) => (id in z ? z[id] : 1e6) };
  FOCUS = null;
}

// ある掲示物について、要素ごとのつながり（線の組）を集める。仲間がいない要素は入れない
function kindsFor(id) {
  const { list, center } = LINK;
  const me = list.find((p) => p.id === id);
  const kinds = [];
  LINK_KEYS.forEach((key) => {
    let pairs = [];
    if (key === "manual") {
      // 自分でつないだ組は、線でつながっているまとまりごと（A–B と B–C は1つのまとまり）
      const links = LINKS.filter((l) => center[l.a] && center[l.b]);
      const group = new Set([id]);
      let grown = true;
      while (grown) {
        grown = false;
        links.forEach((l) => {
          if (group.has(l.a) !== group.has(l.b)) { group.add(l.a); group.add(l.b); grown = true; }
        });
      }
      pairs = links.filter((l) => group.has(l.a) && group.has(l.b)).map((l) => [l.a, l.b, "manual"]);
    } else if (key === "ref") {
      // この掲示物についている URL ごとに、その URL とつながっている掲示物をすべて出す（URL の札から各掲示物へ線を引く）
      // 書き方が少し違うだけの同じ URL（末尾の / や http と https の違いなど）も同じ札として扱い、札は1枚にまとめる
      const key = (refId) => {
        const r = REFS.find((x) => String(x.id) === String(refId));
        return r ? r.url.trim().replace(/^https?:\/\/(www\.)?/i, "").replace(/#.*$/, "").replace(/\/+$/, "").toLowerCase() : String(refId);
      };
      const shown = document.querySelectorAll("#board .ref");
      const rep = {};   // URL ごとの、表示に使う札
      shown.forEach((el) => { const k = key(el.dataset.ref); if (!(k in rep)) rep[k] = el.dataset.ref; });
      const myKeys = new Set(REF_POSTS.filter((x) => x.post_id === id).map((x) => key(x.ref_id)));
      const seen = new Set();
      REF_POSTS.forEach((x) => {
        const k = key(x.ref_id);
        if (!myKeys.has(k) || !center[x.post_id] || !(k in rep)) return;
        const pair = "ref:" + rep[k] + "|" + x.post_id;
        if (seen.has(pair)) return;
        seen.add(pair);
        pairs.push(["ref:" + rep[k], x.post_id, "ref"]);
      });
    } else {
      const norm = (v) => (key === "title" && v ? v.replace(/\s+/g, "") : v);   // 見出しは空白の違いを無視
      const v = norm(me[key]);
      if (v) {
        const ids = list.filter((p) => norm(p[key]) === v).map((p) => p.id);
        if (ids.length >= 2) pairs = nearestTree(ids, center).map(([a, b]) => [a, b, key]);
      }
    }
    if (pairs.length) kinds.push({ key, pairs });
  });
  // 最初に出す要素は毎回ランダムにし、そこから順に切り替える
  const start = Math.floor(Math.random() * Math.max(1, kinds.length));
  return kinds.slice(start).concat(kinds.slice(0, start));
}

// クリックとダブルクリックを見分ける
let clickTimer = null, clickId = null;
function onPostClick(post) {
  if (clickTimer && clickId === post.id) {      // 2回目：ダブルクリック → 詳細
    clearTimeout(clickTimer); clickTimer = null;
    openViewer(post);
    return;
  }
  clearTimeout(clickTimer);
  clickId = post.id;
  clickTimer = setTimeout(() => { clickTimer = null; focusStep(post.id); }, DOUBLE_CLICK_MS);
}

// 1回クリック：つながりを見る／別の要素に切り替える／一巡したら戻る
function focusStep(id) {
  if (FOCUS && FOCUS.id === id) {
    FOCUS.i++;
    if (FOCUS.i >= FOCUS.kinds.length) { clearFocus(); return; }
  } else {
    FOCUS = { id, kinds: kindsFor(id), i: 0 };
  }
  showFocus();
}

function showFocus() {
  const board = $("board");
  board.querySelectorAll(".links").forEach((e) => e.remove());
  const kind = FOCUS.kinds[FOCUS.i];
  const pairs = kind ? kind.pairs : [];
  const keep = new Set([FOCUS.id]);
  pairs.forEach(([a, b]) => { keep.add(a); keep.add(b); });
  board.classList.add("focusing");
  board.querySelectorAll(".post").forEach((box) => box.classList.toggle("away", !keep.has(box.dataset.id)));
  board.querySelectorAll(".ref").forEach((el) => el.classList.toggle("off", !keep.has("ref:" + el.dataset.ref)));
  // URL の札の中心は、表示した後の実際の大きさから計算する
  const center = { ...LINK.center };
  board.querySelectorAll(".ref:not(.off)").forEach((el) => {
    center["ref:" + el.dataset.ref] = [
      (el.offsetLeft + el.offsetWidth / 2) / board.clientWidth,
      (el.offsetTop + el.offsetHeight / 2) / board.clientHeight,
    ];
  });
  const drawable = pairs.filter(([a, b]) => center[a] && center[b]);
  if (drawable.length) drawLineLayers(board, drawable, center, LINK.zOf, LINK.rects);
}

function clearFocus() {
  FOCUS = null;
  const board = $("board");
  board.classList.remove("focusing");
  board.querySelectorAll(".links").forEach((e) => e.remove());
  board.querySelectorAll(".post.away").forEach((box) => box.classList.remove("away"));
  board.querySelectorAll(".ref").forEach((el) => el.classList.add("off"));
}

// 掲示物のない青い部分をクリックしたら、全部見える状態に戻る
$("board").addEventListener("click", (e) => { if (e.target === $("board") && FOCUS) clearFocus(); });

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
