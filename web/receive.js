"use strict";

const token = location.hash.slice(1);
if (/^[A-Za-z0-9_-]{32}$/.test(token) && /^\d{1,3}(\.\d{1,3}){3}:\d{1,5}$/.test(location.host)) {
  const action = document.getElementById("open");
  action.href = "listpad-kindle://receive?from=" + encodeURIComponent(location.href);
  action.hidden = false;
  document.getElementById("link").value = location.href;
  document.getElementById("manual").hidden = false;
} else {
  document.getElementById("invalid").hidden = false;
}
