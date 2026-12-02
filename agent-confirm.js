/*
 * agent-confirm.js  -  Cruise Office
 * "Are you (NAME)?" check for the Agent ID box on the agent script pages.
 *
 * HOW TO INSTALL
 *   1. Upload this file to the same GitHub folder as the script pages.
 *   2. On every page that has an Agent ID box, add this one line right
 *      after the page's own closing </script> tag:
 *          <script src="agent-confirm.js"></script>
 *   3. Put the CRM lookup address in LOOKUP_URL below.
 *      Until LOOKUP_URL is filled in, this file does nothing and the
 *      pages behave exactly as they do today.
 *
 * WHAT THE CRM LOOKUP HAS TO DO
 *   Request:  POST with form fields
 *               agentId = 1234
 *               apiKey  = (the same key the payment form already sends)
 *   Reply:    {"found": true, "name": "Jane Smith"}
 *             {"found": false}                        when no agent has that ID
 *   It must allow requests from the page's website (CORS), the same way
 *   /Reservations/SubmitSale already does.
 *   If it answers 429 (too many lookups), the agent is asked to wait. The
 *   wait comes from the Retry-After header when the browser is allowed to
 *   read it (Access-Control-Expose-Headers: Retry-After).
 */
(function () {
  "use strict";

  // ======================= SETTINGS =======================
  var SETTINGS = {
    // Address in the CRM that turns an Agent ID into a name.
    // Set it to "" to switch the pop-up off.
    LOOKUP_URL: "https://api.emailclogs.com/Agents/Lookup",

    // The box pops up as soon as this many digits are typed.
    // Use 0 to wait until the agent leaves the Agent ID box instead.
    ID_LENGTH: 4,

    // If the CRM can't be reached:
    //   true  = warn the agent, then let them continue so a sale isn't lost
    //   false = the agent can't submit until the CRM answers
    ALLOW_IF_LOOKUP_DOWN: true,

    // How long to wait for the CRM before giving up (milliseconds).
    TIMEOUT_MS: 8000
  };
  // ========================================================

  var extra = window.AGENT_CONFIRM_SETTINGS;
  if (extra) {
    for (var key in extra) {
      if (Object.prototype.hasOwnProperty.call(extra, key)) SETTINGS[key] = extra[key];
    }
  }
  if (!SETTINGS.LOOKUP_URL || !window.fetch) return;

  var CSS = [
    ".ac-overlay{position:fixed;top:0;left:0;right:0;bottom:0;z-index:2147483000;background:rgba(15,42,60,.55);display:none}",
    ".ac-overlay.ac-open{display:block}",
    ".ac-box{position:absolute;left:50%;transform:translateX(-50%);width:420px;max-width:calc(100% - 24px);box-sizing:border-box;background:#fff;border-radius:12px;padding:22px 22px 20px;box-shadow:0 18px 50px rgba(0,0,0,.35);font-family:system-ui,-apple-system,'Segoe UI',Roboto,Arial,sans-serif;color:#0f2a3c;text-align:center;outline:none}",
    ".ac-lead{font-size:17px;line-height:1.35;font-weight:600;margin:0}",
    ".ac-name{font-size:27px;line-height:1.2;font-weight:800;letter-spacing:.3px;margin:4px 0 0;overflow-wrap:anywhere}",
    ".ac-sub{font-size:14px;line-height:1.4;color:#566772;margin:8px 0 0}",
    ".ac-actions{display:flex;gap:10px;justify-content:center;flex-wrap:wrap;margin-top:18px}",
    ".ac-btn{font:inherit;font-size:16px;font-weight:700;padding:11px 18px;border-radius:8px;cursor:pointer;border:2px solid transparent;min-width:150px}",
    ".ac-primary{background:#1e7e34;color:#fff}",
    ".ac-primary:hover{background:#19692c}",
    ".ac-secondary{background:#fff;color:#0f2a3c;border-color:#b9c4cb}",
    ".ac-secondary:hover{background:#f1f5f7}",
    ".ac-btn:focus-visible{outline:3px solid #0fa3b1;outline-offset:2px}",
    ".ac-btn[disabled]{opacity:.55;cursor:default}",
    ".ac-spin{display:inline-block;width:16px;height:16px;margin-right:8px;vertical-align:-2px;border:2px solid #0f2a3c;border-right-color:transparent;border-radius:50%;animation:ac-spin .6s linear infinite}",
    "@keyframes ac-spin{to{transform:rotate(360deg)}}",
    ".ac-chip{display:none;margin-top:4px;font-size:13px;font-weight:600}",
    ".ac-chip.ac-show{display:block}",
    ".ac-chip.ac-good{color:#1e7e34}",
    ".ac-chip.ac-caution{color:#8a5a00}",
    "input.ac-ok{border:2px solid #28a745 !important;box-shadow:0 0 6px #28a745}",
    "input.ac-warn{border:2px solid #d39e00 !important;box-shadow:0 0 6px #d39e00}"
  ].join("\n");

  function make(tag, cls) {
    var node = document.createElement(tag);
    if (cls) node.className = cls;
    return node;
  }

  // ---------------- the pop-up box (one per page) ----------------
  var ui = null;

  function buildUi() {
    if (ui) return ui;

    var style = make("style");
    style.textContent = CSS;
    (document.head || document.documentElement).appendChild(style);

    var overlay = make("div", "ac-overlay");
    var box = make("div", "ac-box");
    box.setAttribute("role", "dialog");
    box.setAttribute("aria-modal", "true");
    box.setAttribute("aria-labelledby", "ac-lead");
    box.tabIndex = -1;

    var lead = make("p", "ac-lead");
    lead.id = "ac-lead";
    var name = make("p", "ac-name");
    var sub = make("p", "ac-sub");
    var actions = make("div", "ac-actions");
    var primary = make("button", "ac-btn ac-primary");
    var secondary = make("button", "ac-btn ac-secondary");
    primary.type = "button";
    secondary.type = "button";

    actions.appendChild(primary);
    actions.appendChild(secondary);
    box.appendChild(lead);
    box.appendChild(name);
    box.appendChild(sub);
    box.appendChild(actions);
    overlay.appendChild(box);
    document.body.appendChild(overlay);

    ui = {
      overlay: overlay, box: box, lead: lead, name: name, sub: sub,
      primary: primary, secondary: secondary,
      onPrimary: null, onSecondary: null, anchor: null, armedAt: 0, timer: null
    };

    // A short pause before the buttons work, so a key that was already
    // on its way down can't answer the question by accident.
    function press(which) {
      return function () {
        if (Date.now() < ui.armedAt) return;
        var fn = which === "primary" ? ui.onPrimary : ui.onSecondary;
        if (fn) fn();
      };
    }
    primary.addEventListener("click", press("primary"));
    secondary.addEventListener("click", press("secondary"));

    overlay.addEventListener("keydown", function (e) {
      if (e.key === "Escape") {
        e.preventDefault();
        var fn = ui.onSecondary || ui.onPrimary;
        if (fn) fn();
        return;
      }
      if (e.key === "Tab") {
        var stops = [];
        if (ui.primary.style.display !== "none" && !ui.primary.disabled) stops.push(ui.primary);
        if (ui.secondary.style.display !== "none") stops.push(ui.secondary);
        e.preventDefault();
        if (!stops.length) return;
        var at = stops.indexOf(document.activeElement);
        var next = e.shiftKey ? at - 1 : at + 1;
        if (next < 0) next = stops.length - 1;
        if (next >= stops.length) next = 0;
        stops[next].focus();
      }
    });

    window.addEventListener("resize", function () {
      if (ui.overlay.classList.contains("ac-open")) place();
    });

    return ui;
  }

  // Put the box next to the Agent ID field, so it is on screen even when
  // the page sits inside a tall frame.
  function place() {
    var top = 12;
    if (ui.anchor) {
      var rect = ui.anchor.getBoundingClientRect();
      var room = window.innerHeight - ui.box.offsetHeight - 12;
      top = Math.min(Math.max(rect.top - 8, 12), Math.max(room, 12));
    }
    ui.box.style.top = top + "px";
  }

  function setButton(btn, spec) {
    if (spec) {
      btn.textContent = spec.label;
      btn.style.display = "";
    } else {
      btn.textContent = "";
      btn.style.display = "none";
    }
  }

  // Holds the main button for a few seconds ("Try again in 5s") when the
  // CRM says it is getting too many lookups.
  function stopCountdown() {
    if (!ui) return;
    if (ui.timer) { clearInterval(ui.timer); ui.timer = null; }
    ui.primary.disabled = false;
  }

  function startCountdown(label, seconds) {
    var left = seconds;
    ui.primary.disabled = true;
    ui.primary.textContent = label + " in " + left + "s";
    ui.timer = setInterval(function () {
      left--;
      if (left > 0) {
        ui.primary.textContent = label + " in " + left + "s";
        return;
      }
      stopCountdown();
      ui.primary.textContent = label;
      if (ui.overlay.classList.contains("ac-open")) ui.primary.focus();
    }, 1000);
  }

  // opts: { anchor, lead, name, sub, busy, hold, primary:{label,fn}, secondary:{label,fn} }
  function openBox(opts) {
    buildUi();
    stopCountdown();
    ui.anchor = opts.anchor || null;

    ui.lead.textContent = "";
    if (opts.busy) ui.lead.appendChild(make("span", "ac-spin"));
    ui.lead.appendChild(document.createTextNode(opts.lead || ""));

    ui.name.textContent = opts.name || "";
    ui.name.style.display = opts.name ? "" : "none";
    ui.sub.textContent = opts.sub || "";
    ui.sub.style.display = opts.sub ? "" : "none";

    setButton(ui.primary, opts.primary);
    setButton(ui.secondary, opts.secondary);
    ui.onPrimary = opts.primary ? opts.primary.fn : null;
    ui.onSecondary = opts.secondary ? opts.secondary.fn : null;
    ui.armedAt = Date.now() + 300;
    if (opts.primary && opts.hold > 0) startCountdown(opts.primary.label, opts.hold);

    ui.overlay.classList.add("ac-open");
    place();
    (opts.primary && !ui.primary.disabled ? ui.primary : ui.box).focus();
  }

  function closeBox() {
    if (!ui) return;
    stopCountdown();
    ui.overlay.classList.remove("ac-open");
    ui.onPrimary = null;
    ui.onSecondary = null;
  }

  // ---------------- asking the CRM ----------------
  function lowerKeys(obj) {
    var out = {};
    for (var k in obj) {
      if (Object.prototype.hasOwnProperty.call(obj, k)) out[k.toLowerCase()] = obj[k];
    }
    return out;
  }

  function readReply(status, ok, text) {
    if (status === 404) return { found: false };
    if (!ok) throw new Error("Lookup answered " + status);

    text = (text || "").trim();
    if (text.charAt(0) === "<") throw new Error("Lookup sent back a web page");

    var data;
    try { data = JSON.parse(text); } catch (err) { data = text; }

    var name = "";
    if (data && typeof data === "object") {
      var o = lowerKeys(data);
      if (o.found === false || o.success === false) return { found: false };
      name = o.name || o.fullname || o.agentname ||
        [o.firstname, o.lastname].filter(Boolean).join(" ");
    } else if (typeof data === "string") {
      name = data;
    }

    name = String(name || "").replace(/\s+/g, " ").trim();
    if (!name || name.length > 80) return { found: false };
    if (/^(not\s*found|invalid|unknown|none|null|false|error)\b/i.test(name)) return { found: false };
    return { found: true, name: name };
  }

  function lookup(id, apiKey) {
    var body = new FormData();
    body.append("agentId", id);
    if (apiKey) body.append("apiKey", apiKey);

    var stopper = window.AbortController ? new AbortController() : null;
    var timer = setTimeout(function () { if (stopper) stopper.abort(); }, SETTINGS.TIMEOUT_MS);
    function done() { clearTimeout(timer); }

    return fetch(SETTINGS.LOOKUP_URL, {
      method: "POST",
      body: body,
      signal: stopper ? stopper.signal : undefined
    }).then(function (resp) {
      if (resp.status === 429) {
        var busy = new Error("Lookup is busy");
        busy.busy = true;
        busy.wait = parseInt(resp.headers.get("Retry-After"), 10) || 0;
        throw busy;
      }
      return resp.text().then(function (text) {
        done();
        return readReply(resp.status, resp.ok, text);
      });
    }).catch(function (err) {
      done();
      throw err;
    });
  }

  // ---------------- one Agent ID box ----------------
  function attach(input) {
    var form = input.form;
    var confirmedId = null;   // the ID the agent said "Yes" to
    var activeId = null;      // the ID the pop-up is currently about
    var round = 0;            // lets a newer lookup cancel an older one

    var chip = make("small", "ac-chip");
    input.insertAdjacentElement("afterend", chip);

    function digits() { return (input.value || "").replace(/\D/g, ""); }
    function isConfirmed() { return !!confirmedId && digits() === confirmedId; }

    function clearConfirmation() {
      confirmedId = null;
      chip.className = "ac-chip";
      chip.textContent = "";
      input.classList.remove("ac-ok", "ac-warn");
    }

    function focusNext() {
      var next = form && form.querySelector('input[name="firstName"]');
      if (!next && form) {
        var all = Array.prototype.slice.call(form.elements);
        for (var i = all.indexOf(input) + 1; i < all.length; i++) {
          if (all[i].type !== "hidden" && !all[i].disabled) { next = all[i]; break; }
        }
      }
      if (next) next.focus();
    }

    function accept(id, name) {
      confirmedId = id;
      activeId = null;
      if (name) {
        chip.textContent = "✅ " + name;
        chip.className = "ac-chip ac-show ac-good";
        input.classList.remove("ac-warn");
        input.classList.add("ac-ok");
      } else {
        chip.textContent = "⚠️ Agent ID not checked";
        chip.className = "ac-chip ac-show ac-caution";
        input.classList.remove("ac-ok");
        input.classList.add("ac-warn");
      }
      closeBox();
      focusNext();
    }

    function reenter() {
      round++;
      activeId = null;
      input.value = "";
      clearConfirmation();
      closeBox();
      input.focus();
    }

    function check(id, force) {
      if (!id) return;
      if (activeId === id && !force) return;   // already asking about this ID
      activeId = id;
      var mine = ++round;

      openBox({
        anchor: input,
        busy: true,
        lead: "Checking Agent ID " + id + "…",
        secondary: { label: "Cancel", fn: reenter }
      });

      var keyField = form && form.querySelector('input[name="apiKey"]');
      lookup(id, keyField ? keyField.value : "").then(function (res) {
        if (mine !== round) return;
        if (res.found) {
          openBox({
            anchor: input,
            lead: "Are you",
            name: res.name.toUpperCase() + "?",
            sub: "Agent ID " + id,
            primary: { label: "Yes, that’s me", fn: function () { accept(id, res.name); } },
            secondary: { label: "No, re-enter ID", fn: reenter }
          });
        } else {
          openBox({
            anchor: input,
            lead: "No agent found for ID " + id,
            sub: "Check the number and type it again.",
            primary: { label: "Re-enter ID", fn: reenter }
          });
        }
      }, function (err) {
        if (mine !== round) return;
        var busy = !!(err && err.busy);
        // Wait as long as the CRM asks; if the browser can't read that, 6 seconds.
        var wait = busy ? Math.min(Math.max(err.wait || 6, 1), 60) : 0;
        openBox({
          anchor: input,
          lead: busy ? "The agent lookup is busy" : "Couldn’t check Agent ID " + id,
          sub: busy ? "Too many lookups at once. It will free up in a moment."
                    : "The lookup isn’t answering right now.",
          hold: wait,
          primary: { label: "Try again", fn: function () { check(id, true); } },
          secondary: SETTINGS.ALLOW_IF_LOOKUP_DOWN
            ? { label: "Continue without checking", fn: function () { accept(id, ""); } }
            : { label: "Re-enter ID", fn: reenter }
        });
      });
    }

    input.addEventListener("input", function () {
      var v = digits();
      if (confirmedId && v !== confirmedId) clearConfirmation();
      if (SETTINGS.ID_LENGTH && v.length === SETTINGS.ID_LENGTH && v !== confirmedId) check(v);
    });

    // Leaving the box with an ID that hasn't been confirmed yet.
    input.addEventListener("change", function () {
      var v = digits();
      if (v && v !== confirmedId) check(v);
    });

    input.addEventListener("keydown", function (e) {
      if (e.key !== "Enter") return;
      e.preventDefault();
      var v = digits();
      if (v && v !== confirmedId) check(v);
    });

    // No payment goes through until the Agent ID has been confirmed.
    // Listening on the document (capture) runs before the page's own
    // submit code, so the pages themselves don't need to be changed.
    if (form) {
      document.addEventListener("submit", function (e) {
        if (e.target !== form || isConfirmed()) return;
        e.preventDefault();
        e.stopPropagation();
        var v = digits();
        if (v) check(v); else input.focus();
      }, true);
    }

    // The page empties the form after a successful sale without telling
    // anyone, so keep the green check in step with what's in the box.
    setInterval(function () {
      if (confirmedId && digits() !== confirmedId) clearConfirmation();
    }, 400);
  }

  function start() {
    var boxes = document.querySelectorAll('input[name="agentId"]');
    for (var i = 0; i < boxes.length; i++) attach(boxes[i]);
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", start);
  } else {
    start();
  }
})();
