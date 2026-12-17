// Image sidecar (Phase 4.0 experiment): one decorative <img> per card,
// appended last so the text adapter's child indices are unchanged. IMGS is
// indexed by slot (null = no image). With IMG.reserve the intrinsic box is
// reserved by width/height attributes; without it the card grows on load.
function imgOf(li, s) {
  let im = li.lastElementChild;
  if (!im || im.tagName !== "IMG") {
    im = document.createElement("img");
    im.alt = ""; im.decoding = "async"; im.loading = "eager";
    if (IMG.reserve) { im.width = IMG.w; im.height = IMG.h; }
    li.append(im);
  }
  const u = s >= 0 ? IMGS[s] : null;
  if (u) { if (im.getAttribute("src") !== u) im.src = u; im.hidden = false; }
  else { im.removeAttribute("src"); im.hidden = true; }
}
const vBindText = vBind, vAdoptText = vAdopt;
vBind = (li, s, pos) => { vBindText(li, s, pos); imgOf(li, s); };
vAdopt = () => vAdoptText().map(li => { imgOf(li, slotOf.get(li.dataset.key) ?? -1); return li; });
