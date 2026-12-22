(function(){
  if (window.__ptProbe) return;
  var P = window.__ptProbe = { valueReads: [], valueWrites: [], listeners: [], attrReads: [], observers: [] };
  function stack(){ try { return String(new Error().stack || ""); } catch(e) { return ""; } }
  function fromExtension(s){ return s.indexOf("chrome-extension://") !== -1 || s.indexOf("moz-extension://") !== -1; }
  function desc(el){ try { return (el.tagName||"") + "#" + (el.id||"") + "[name=" + ((el.getAttribute && el.getAttribute("name")) || "") + "][ac=" + ((el.getAttribute && el.getAttribute("autocomplete")) || "") + "][type=" + ((el.getAttribute && el.getAttribute("type")) || "") + "]"; } catch(e) { return "?"; } }
  function sensitive(el){
    if (!el || !el.getAttribute) return false;
    var t=(el.getAttribute("type")||"").toLowerCase(); if (t==="password") return true;
    var ac=(el.getAttribute("autocomplete")||"").toLowerCase(); if (/(^|\s)cc-/.test(ac)) return true;
    var s=["name","id","aria-label","placeholder"].map(function(a){return el.getAttribute(a)||""}).join(" ");
    return /card|cvv|cvc|csc|pan|iban|routing|ssn|exp/i.test(s);
  }
  P.isSensitive = sensitive;
  var vp = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value");
  Object.defineProperty(HTMLInputElement.prototype, "value", {
    configurable: true, enumerable: vp.enumerable,
    get: function(){ if (sensitive(this)) { var s=stack(); P.valueReads.push({ el: desc(this), ext: fromExtension(s), stack: s.slice(0, 600) }); } return vp.get.call(this); },
    set: function(v){ if (sensitive(this)) { var s=stack(); P.valueWrites.push({ el: desc(this), ext: fromExtension(s) }); } return vp.set.call(this, v); }
  });
  var ae = EventTarget.prototype.addEventListener;
  EventTarget.prototype.addEventListener = function(type, fn, opts){
    try { var s = stack(); if (sensitive(this) || (this && this.tagName === "IFRAME")) P.listeners.push({ el: desc(this), type: String(type), ext: fromExtension(s) }); } catch(e) {}
    return ae.call(this, type, fn, opts);
  };
  var ga = Element.prototype.getAttribute;
  Element.prototype.getAttribute = function(name){
    if (name === "value" && sensitive(this)) { var s = stack(); P.attrReads.push({ el: desc(this), ext: fromExtension(s) }); }
    return ga.call(this, name);
  };
  var mo = MutationObserver.prototype.observe;
  MutationObserver.prototype.observe = function(target, opts){
    var s = stack(); P.observers.push({ target: target && target.nodeType === 9 ? "#document" : desc(target), ext: fromExtension(s) });
    return mo.call(this, target, opts);
  };
  P.mark = function(){ if (document.documentElement) document.documentElement.setAttribute("data-pt-probe", "installed"); };
  if (document.documentElement) P.mark(); else document.addEventListener("readystatechange", P.mark, { once: true });
})();
