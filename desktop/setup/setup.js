const form = document.querySelector("form");
const address = form.querySelector("input");
address.value = localStorage.getItem("bridge") || "";
form.onsubmit = (event) => {
  event.preventDefault();
  const url = new URL(address.value);
  if (
    (url.protocol !== "https:" &&
      !(url.protocol === "http:" && url.hostname === "127.0.0.1")) ||
    url.username ||
    url.password ||
    url.href !== url.origin + "/"
  ) {
    form.querySelector("[role=alert]").textContent =
      "Use your bridge’s HTTPS origin without a path.";
    return;
  }
  localStorage.setItem("bridge", url.origin);
  location.assign(url.origin);
};

// Only a previously validated origin can be reopened. The tray always offers a way back.
if (address.value && !new URLSearchParams(location.search).has("setup")) {
  form.requestSubmit();
}
