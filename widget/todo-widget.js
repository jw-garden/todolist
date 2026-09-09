// Variables used by Scriptable.
// These must be at the very top of the file. Do not edit.
// icon-color: deep-purple; icon-glyph: check-double;

/**
 * 주간 투두리스트 — iOS 홈 화면 위젯 (Scriptable)
 *
 * Firestore 에서 오늘 날짜의 할 일을 읽어 보여준다.
 * 완료된 항목은 취소선 + 흐린 색으로 표시한다.
 *
 * 처음 한 번만 설정하면 된다:
 *   1) https://jw-garden.github.io/todolist/ 에서 Google 로그인
 *   2) "위젯 연결" 버튼을 눌러 토큰을 복사
 *   3) Scriptable 에서 이 스크립트를 실행하고 "연결 토큰 입력"에 붙여넣기
 *
 * 토큰은 iOS 키체인에만 저장되고 다른 곳으로 전송되지 않는다.
 */

const PROJECT_ID = "todolist-garden";
const API_KEY = "AIzaSyCl-a4HKoynmJxUX8xpLSUAOQeBOg7so4Y"; // 웹 API 키는 공개용 식별자다
const APP_URL = "https://jw-garden.github.io/todolist/";

const K_REFRESH = "todolist.refreshToken";
const K_ID = "todolist.idToken";
const K_ID_EXP = "todolist.idTokenExp";
const K_UID = "todolist.uid";
const CACHE_NAME = "todolist-widget-cache.json";

const WEEKDAY = ["일", "월", "화", "수", "목", "금", "토"];

// ---------------------------------------------------------------- 색상
const C = {
  bg: Color.dynamic(new Color("#ffffff"), new Color("#1c1c21")),
  text: Color.dynamic(new Color("#1c1c20"), new Color("#ededf2")),
  dim: Color.dynamic(new Color("#6b6b78"), new Color("#9a9aa8")),
  faint: Color.dynamic(new Color("#a8a8b5"), new Color("#66666f")),
  accent: Color.dynamic(new Color("#4f46e5"), new Color("#8b83f7")),
  danger: Color.dynamic(new Color("#d24b4b"), new Color("#e97070"))
};

// ---------------------------------------------------------------- 유틸
function pad2(n) { return String(n).padStart(2, "0"); }

function isoDate(d) {
  return d.getFullYear() + "-" + pad2(d.getMonth() + 1) + "-" + pad2(d.getDate());
}

function labelDate(d) {
  return (d.getMonth() + 1) + "월 " + d.getDate() + "일 (" + WEEKDAY[d.getDay()] + ")";
}

function hhmm(d) {
  const h = d.getHours();
  const ap = h < 12 ? "오전" : "오후";
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return ap + " " + h12 + ":" + pad2(d.getMinutes());
}

/** 글자마다 결합 문자(U+0336)를 붙여 취소선처럼 보이게 한다 — 위젯 텍스트에는 취소선 속성이 없다 */
const STRIKE_MARK = String.fromCharCode(0x0336); // COMBINING LONG STROKE OVERLAY
function strike(s) {
  return Array.from(String(s)).map(function (ch) { return ch + STRIKE_MARK; }).join("");
}

// ---------------------------------------------------------------- 인증
/** Firestore REST 응답의 타입 표기를 평범한 값으로 되돌린다 */
function decodeValue(v) {
  if (v === null || v === undefined) return null;
  if ("nullValue" in v) return null;
  if ("stringValue" in v) return v.stringValue;
  if ("booleanValue" in v) return v.booleanValue;
  if ("integerValue" in v) return Number(v.integerValue);
  if ("doubleValue" in v) return Number(v.doubleValue);
  if ("timestampValue" in v) return v.timestampValue;
  if ("arrayValue" in v) return (v.arrayValue.values || []).map(decodeValue);
  if ("mapValue" in v) {
    const out = {};
    const f = (v.mapValue && v.mapValue.fields) || {};
    Object.keys(f).forEach(function (k) { out[k] = decodeValue(f[k]); });
    return out;
  }
  return null;
}

function getRefreshToken() {
  return Keychain.contains(K_REFRESH) ? Keychain.get(K_REFRESH) : null;
}

/** 저장해둔 ID 토큰이 아직 유효하면 재사용하고, 아니면 갱신 토큰으로 새로 받는다 */
async function getIdToken() {
  const refresh = getRefreshToken();
  if (!refresh) throw new AppError("NEEDS_SETUP", "연결이 필요합니다");

  if (Keychain.contains(K_ID) && Keychain.contains(K_ID_EXP)) {
    const exp = Number(Keychain.get(K_ID_EXP));
    // 만료 2분 전부터는 미리 갱신한다
    if (Number.isFinite(exp) && Date.now() < exp - 120000) {
      return { idToken: Keychain.get(K_ID), uid: Keychain.get(K_UID) };
    }
  }

  const req = new Request("https://securetoken.googleapis.com/v1/token?key=" + API_KEY);
  req.method = "POST";
  req.headers = { "Content-Type": "application/x-www-form-urlencoded" };
  req.body = "grant_type=refresh_token&refresh_token=" + encodeURIComponent(refresh);

  let res;
  try {
    res = await req.loadJSON();
  } catch (e) {
    throw new AppError("NETWORK", "네트워크에 연결할 수 없습니다");
  }

  if (!res || res.error) {
    const msg = (res && res.error && (res.error.message || res.error.status)) || "알 수 없는 오류";
    // 토큰이 폐기됐거나 만료된 경우 — 다시 연결해야 한다
    if (/TOKEN_EXPIRED|INVALID_REFRESH_TOKEN|USER_DISABLED|USER_NOT_FOUND|invalid_grant/i.test(msg)) {
      Keychain.remove(K_ID);
      throw new AppError("NEEDS_SETUP", "다시 연결해 주세요");
    }
    throw new AppError("AUTH", "인증 실패: " + msg);
  }

  const idToken = res.id_token;
  const uid = res.user_id;
  const ttl = Number(res.expires_in || 3600) * 1000;

  Keychain.set(K_ID, idToken);
  Keychain.set(K_ID_EXP, String(Date.now() + ttl));
  Keychain.set(K_UID, uid);
  if (res.refresh_token) Keychain.set(K_REFRESH, res.refresh_token); // 갱신 토큰이 교체될 수 있다

  return { idToken: idToken, uid: uid };
}

function AppError(kind, message) {
  this.kind = kind;
  this.message = message;
}
AppError.prototype = Object.create(Error.prototype);

// ---------------------------------------------------------------- 데이터
async function fetchToday(auth, dateIso) {
  const url = "https://firestore.googleapis.com/v1/projects/" + PROJECT_ID +
              "/databases/(default)/documents/users/" + auth.uid + "/days/" + dateIso;
  const req = new Request(url);
  req.headers = { Authorization: "Bearer " + auth.idToken };

  let res;
  try {
    res = await req.loadJSON();
  } catch (e) {
    throw new AppError("NETWORK", "네트워크에 연결할 수 없습니다");
  }

  if (res && res.error) {
    const code = res.error.code;
    // 문서가 없다 = 그 날 할 일이 없다 (오류가 아니다)
    if (code === 404) return [];
    if (code === 401 || code === 403) {
      throw new AppError("PERMISSION", "접근 권한이 없습니다 (보안 규칙 확인)");
    }
    throw new AppError("SERVER", res.error.message || "서버 오류");
  }

  const items = res && res.fields && res.fields.items ? decodeValue(res.fields.items) : [];
  return Array.isArray(items) ? items : [];
}

// ---------------------------------------------------------------- 캐시
function cachePath() {
  const fm = FileManager.local();
  return fm.joinPath(fm.cacheDirectory(), CACHE_NAME);
}

function saveCache(dateIso, items) {
  try {
    FileManager.local().writeString(cachePath(),
      JSON.stringify({ date: dateIso, items: items, at: Date.now() }));
  } catch (e) { /* 캐시 실패는 무시한다 */ }
}

function loadCache(dateIso) {
  try {
    const fm = FileManager.local();
    const p = cachePath();
    if (!fm.fileExists(p)) return null;
    const c = JSON.parse(fm.readString(p));
    return c && c.date === dateIso ? c : null;
  } catch (e) {
    return null;
  }
}

// ---------------------------------------------------------------- 위젯 그리기
function maxRowsFor(family) {
  if (family === "small") return 3;
  if (family === "large") return 12;
  return 6; // medium, accessoryRectangular 등
}

function buildWidget(opts) {
  const family = config.widgetFamily || "medium";
  const w = new ListWidget();
  w.backgroundColor = C.bg;
  w.setPadding(14, 15, 14, 15);
  w.url = APP_URL;

  // ── 머리말
  const head = w.addStack();
  head.centerAlignContent();

  const title = head.addText("오늘 할 일");
  title.font = Font.boldSystemFont(family === "small" ? 13 : 15);
  title.textColor = C.text;

  head.addSpacer();

  if (opts.items) {
    const done = opts.items.filter(function (t) { return t.done; }).length;
    const count = head.addText(done + "/" + opts.items.length);
    count.font = Font.mediumSystemFont(family === "small" ? 11 : 12);
    count.textColor = done === opts.items.length && opts.items.length > 0 ? C.accent : C.dim;
  }

  const sub = w.addText(labelDate(opts.date));
  sub.font = Font.systemFont(family === "small" ? 10 : 11);
  sub.textColor = C.faint;

  w.addSpacer(family === "small" ? 6 : 9);

  // ── 오류 / 안내
  if (opts.error) {
    const box = w.addText(opts.error.message);
    box.font = Font.mediumSystemFont(family === "small" ? 11 : 12);
    box.textColor = C.danger;
    if (opts.error.kind === "NEEDS_SETUP") {
      const help = w.addText("Scriptable 에서 이 스크립트를 실행해 토큰을 입력하세요.");
      help.font = Font.systemFont(10);
      help.textColor = C.faint;
    }
    w.addSpacer();
    return w;
  }

  // ── 목록
  const items = opts.items || [];
  if (items.length === 0) {
    const none = w.addText("오늘은 등록된 할 일이 없어요.");
    none.font = Font.systemFont(family === "small" ? 11 : 12);
    none.textColor = C.faint;
    w.addSpacer();
    return w;
  }

  // 남은 일을 먼저, 완료한 일을 뒤로
  const sorted = items.slice().sort(function (a, b) {
    return (a.done ? 1 : 0) - (b.done ? 1 : 0);
  });

  const limit = maxRowsFor(family);
  const shown = sorted.slice(0, limit);
  const fontSize = family === "small" ? 11 : 12.5;

  shown.forEach(function (t, i) {
    if (i > 0) w.addSpacer(family === "small" ? 3 : 4);
    const row = w.addStack();
    row.topAlignContent();

    const mark = row.addText(t.done ? "✓" : "○");
    mark.font = Font.systemFont(fontSize);
    mark.textColor = t.done ? C.accent : C.faint;
    mark.lineLimit = 1;

    row.addSpacer(6);

    const label = row.addText(t.done ? strike(t.text) : t.text);
    label.font = Font.systemFont(fontSize);
    label.textColor = t.done ? C.faint : C.text;
    label.lineLimit = 1;
  });

  if (sorted.length > limit) {
    w.addSpacer(4);
    const more = w.addText("+" + (sorted.length - limit) + "개 더");
    more.font = Font.systemFont(family === "small" ? 10 : 11);
    more.textColor = C.faint;
  }

  w.addSpacer();

  // ── 꼬리말
  const foot = w.addStack();
  foot.centerAlignContent();
  const when = foot.addText(hhmm(new Date()) + " 기준");
  when.font = Font.systemFont(9);
  when.textColor = C.faint;
  if (opts.stale) {
    foot.addSpacer();
    const off = foot.addText("오프라인");
    off.font = Font.systemFont(9);
    off.textColor = C.danger;
  }

  return w;
}

// ---------------------------------------------------------------- 실행
async function loadTodayItems() {
  const now = new Date();
  const dateIso = isoDate(now);
  try {
    const auth = await getIdToken();
    const items = await fetchToday(auth, dateIso);
    saveCache(dateIso, items);
    return { date: now, items: items, stale: false };
  } catch (e) {
    // 네트워크 문제라면 마지막으로 받아둔 오늘 데이터를 보여준다
    if (e.kind === "NETWORK") {
      const c = loadCache(dateIso);
      if (c) return { date: now, items: c.items, stale: true };
    }
    return { date: now, error: { kind: e.kind || "ERROR", message: e.message || String(e) } };
  }
}

async function promptForToken() {
  const a = new Alert();
  a.title = "위젯 연결";
  a.message = "웹 앱에서 로그인한 뒤 '위젯 연결' 버튼으로 복사한 토큰을 붙여넣으세요.";
  a.addTextField("붙여넣기", "");
  a.addAction("저장");
  a.addCancelAction("취소");
  const idx = await a.present();
  if (idx !== 0) return false;

  const v = (a.textFieldValue(0) || "").trim();
  if (!v) {
    const err = new Alert();
    err.title = "값이 비어 있습니다";
    err.addAction("확인");
    await err.present();
    return false;
  }

  Keychain.set(K_REFRESH, v);
  Keychain.remove(K_ID);          // 새 토큰으로 다시 받도록 초기화
  Keychain.remove(K_ID_EXP);

  // 바로 한 번 시도해서 제대로 연결됐는지 알려준다
  const res = new Alert();
  try {
    const auth = await getIdToken();
    await fetchToday(auth, isoDate(new Date()));
    res.title = "연결 성공";
    res.message = "홈 화면에 위젯을 추가하고 이 스크립트를 선택하세요.";
  } catch (e) {
    res.title = "연결 실패";
    res.message = e.message || String(e);
  }
  res.addAction("확인");
  await res.present();
  return true;
}

async function runInApp() {
  const connected = !!getRefreshToken();
  const menu = new Alert();
  menu.title = "주간 투두리스트 위젯";
  menu.message = connected ? "연결됨" : "아직 연결되지 않았습니다";
  menu.addAction("위젯 미리보기");
  menu.addAction(connected ? "연결 토큰 변경" : "연결 토큰 입력");
  if (connected) menu.addDestructiveAction("연결 해제");
  menu.addCancelAction("닫기");

  const idx = await menu.present();
  if (idx === 0) {
    const data = await loadTodayItems();
    const w = buildWidget(data);
    await w.presentMedium();
  } else if (idx === 1) {
    await promptForToken();
  } else if (idx === 2 && connected) {
    [K_REFRESH, K_ID, K_ID_EXP, K_UID].forEach(function (k) {
      if (Keychain.contains(k)) Keychain.remove(k);
    });
    const done = new Alert();
    done.title = "연결을 해제했습니다";
    done.addAction("확인");
    await done.present();
  }
}

if (config.runsInWidget) {
  const data = await loadTodayItems();
  const widget = buildWidget(data);
  // 15분 뒤 갱신을 요청한다 (실제 주기는 iOS 가 정한다)
  widget.refreshAfterDate = new Date(Date.now() + 15 * 60 * 1000);
  Script.setWidget(widget);
} else {
  await runInApp();
}

Script.complete();
