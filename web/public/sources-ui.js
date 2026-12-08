// Shows the live provider quotes behind the index (from /api/sources) under "How it works".
(function () {
  const esc = (t) => String(t).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
  async function load() {
    const el = document.getElementById("sourceList");
    if (!el) return;
    try {
      const j = await (await fetch("/api/sources")).json();
      const rows = (j.quotes || []).map((q) => q.ok
        ? `<span${q.used ? "" : ' style="opacity:.5" title="outlier, not used"'}>${esc(q.name)} <b>$${q.price.toFixed(2)}</b></span>`
        : `<span style="opacity:.5" title="${esc(q.error)}">${esc(q.name)} n/a</span>`);
      if (j.aggregate) rows.push(`<span>median <b>$${j.aggregate.raw.toFixed(2)}</b> from ${j.aggregate.sources} sources</span>`);
      el.innerHTML = "Sources right now: " + rows.join(" · ");
    } catch { el.textContent = ""; }
  }
  load();
  setInterval(load, 120000);
})();
