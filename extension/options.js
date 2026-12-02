const input = document.getElementById("port");
const state = document.getElementById("state");

chrome.storage.local.get("port", (v) => {
  input.value = v?.port || 8801;
});

document.getElementById("save").addEventListener("click", () => {
  const port = Number(input.value);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    state.textContent = "Port tidak valid.";
    return;
  }
  chrome.storage.local.set({ port }, () => {
    state.textContent = `Disimpan: ${port}. Reload tab Logicc-nya.`;
  });
});
