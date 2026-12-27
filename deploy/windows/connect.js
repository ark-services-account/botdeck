const error = document.querySelector("#error");
error.hidden = new URLSearchParams(location.search).get("failed") !== "true";
document.querySelector("form").addEventListener("submit", (event) => {
  event.preventDefault();
  const url = new URL(document.querySelector("#url").value.trim());
  if (!["http:", "https:"].includes(url.protocol)) {
    error.hidden = false;
    return;
  }
  location.assign(url.href);
});
