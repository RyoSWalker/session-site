// 入口：アクティベーションを通ったら本体を読み込む
import { KEY_HASHES } from "./activation/keys.js";
import { checkKey, isStoredHashValid, STORAGE_KEY } from "./activation/activation.js";

const activation = document.getElementById("activation");
const form = document.getElementById("activation-form");
const input = document.getElementById("activation-input");
const error = document.getElementById("activation-error");

function readStored() {
  try {
    return localStorage.getItem(STORAGE_KEY);
  } catch {
    return null;
  }
}

async function startApp() {
  activation.hidden = true;
  const { startApp } = await import("./ui/app.js"); // 本体は通過後に読み込む
  await startApp(document.getElementById("app"));
}

if (isStoredHashValid(readStored(), KEY_HASHES)) {
  startApp();
} else {
  try {
    localStorage.removeItem(STORAGE_KEY); // 無効になったハッシュは消す
  } catch {}
  activation.hidden = false;
  input.focus();

  form.addEventListener("submit", async (ev) => {
    ev.preventDefault();
    error.hidden = true;
    const hash = await checkKey(input.value, KEY_HASHES);
    if (!hash) {
      error.hidden = false;
      input.select();
      return;
    }
    try {
      localStorage.setItem(STORAGE_KEY, hash);
    } catch {}
    startApp();
  });
}
