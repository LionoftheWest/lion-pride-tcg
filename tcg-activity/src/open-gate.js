// One pack open at a time (Nathan 2026-12-15: "people shouldn't be able to open packs until the first packs are open").
// A member on mobile tapped Open twice: the 2nd open spent her last 2 packs, and its reveal replaced the reveal
// of her 10-pack, so she saw 10 cards and not 50. The gate refuses an open while an open request runs or while
// a reveal is on the screen (revealShowing). A refused tap does nothing: no request, no pack spent.
export function makeOpenGate(revealShowing) {
  let busy = false;
  return {
    tryStart() {
      if (busy || revealShowing()) return false;
      busy = true;
      return true;
    },
    done() { busy = false; },
  };
}
