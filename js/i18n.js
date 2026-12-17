/*
 * i18n: tiny string-lookup helper.
 *
 * Only English ships today, but every user-facing string already
 * flows through t("path.to.key") instead of being written inline, so
 * adding Dutch/Danish later is just: load another JSON file shaped
 * like data/strings-en.json, and switch which one I18N.strings points
 * at. No screen's code needs to change.
 */

const I18N = {
  strings: null,
  async load() {
    const res = await fetch("data/strings-en.json");
    this.strings = await res.json();
    return this.strings;
  },
};

function t(path) {
  const parts = path.split(".");
  let node = I18N.strings;
  for (const p of parts) {
    if (!node || !(p in node)) return path;
    node = node[p];
  }
  return node;
}
