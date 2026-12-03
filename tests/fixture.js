/* Shared fixtures for the test suites: the template filled per the docs, and a
   "grounded" variant that cites evidence (SOURCE + data-src / src / assumed). */
"use strict";
const assert = require("node:assert/strict");

/* ─── fixture: the template filled per the docs ─────────────────────── */
const FILL = {
  PROJECT_LABEL:"Platform team", SYSTEM_NAME:"Shop", TAGLINE:"Checkout", SUBTITLE:"How an order travels through the system.",
  MODE_A_LABEL:"Dev", MODE_A_HINT:"local", MODE_B_LABEL:"Prod", MODE_B_HINT:"cloud",
  FLOW_A_LABEL:"Place order", FLOW_A_NAME:"Place order", FLOW_A_NOTE:"Happy path",
  FLOW_B_LABEL:"Pay", FLOW_B_NAME:"Payment", FLOW_B_NOTE:"Card via Stripe",
  FLOW_C_LABEL:"Seed", FLOW_C_NAME:"Seed catalog", FLOW_C_NOTE:"Runs once",
  NODE_USER_LABEL:"Web app", NODE_USER_TECH:"Next.js 15", NODE_USER_PORT_A:":3000", NODE_USER_PORT_B:"shop.example",
  NODE_ORCH_LABEL:"Order API", NODE_ORCH_TECH:"FastAPI", NODE_ORCH_PORT_A:":8080", NODE_ORCH_PORT_B:"api.example",
  NODE_EMBED_LABEL:"Pricing", NODE_EMBED_TECH_A:"Python job", NODE_EMBED_TECH_B:"Cloud Run", NODE_EMBED_PORT_A:":9000", NODE_EMBED_PORT_B:"internal",
  NODE_VECTOR_LABEL_A:"Postgres", NODE_VECTOR_LABEL_B:"Cloud SQL", NODE_VECTOR_TECH_A:"PG 16", NODE_VECTOR_TECH_B:"PG 16 HA", NODE_VECTOR_PORT_A:":5432", NODE_VECTOR_PORT_B:"private IP",
  NODE_LLM_LABEL:"Stripe", NODE_LLM_TECH_A:"test mode", NODE_LLM_TECH_B:"live mode", NODE_LLM_PORT_A:"api.stripe.com", NODE_LLM_PORT_B:"api.stripe.com",
  NODE_SEED_LABEL:"Seeder", NODE_SEED_TECH:"cron", NODE_SEED_PORT:"one-shot"
};
const LONG_LINE = "Cookie: session=" + "x".repeat(184);            /* 200 chars, no break opportunity */
const SECRET = "${{ secrets.DEPLOY_TOKEN }}";                     /* GitHub Actions expression, shown verbatim */

/* String replacement that fails loudly when the template drifts (function replacer: no $-patterns). */
function sub(h, from, to, all){
  const n = h.split(from).length - 1;
  assert.ok(n > 0, `fixture: "${String(from).slice(0,60)}" not found in template`);
  return all ? h.split(from).join(to) : h.replace(from, ()=>to);
}
function buildFixture(tpl){
  let h = tpl;
  /* self-step on a top-row node (flow_c step 1: embed → embed) */
  h = sub(h, 'from:"seed", to:"orch", color:"--c-seed",\n        title:"{{FLOW_C_STEP_1_TITLE}}"', 'from:"embed", to:"embed", color:"--c-seed",\n        title:"{{FLOW_C_STEP_1_TITLE}}"');
  /* ext role node + a step colored --c-ext */
  h = sub(h, 'data-role="compute" data-id="llm"', 'data-role="ext" data-id="llm"');
  h = sub(h, 'from:"orch", to:"llm", color:"--c-compute"', 'from:"orch", to:"llm", color:"--c-ext"');
  /* long payload line and an escaped ${{ }} expression inside template literals */
  h = sub(h, "payloadOffline:\n`POST /endpoint\n", "payloadOffline:\n`POST /endpoint\n" + LONG_LINE + "\n");
  h = sub(h, "`POST /endpoint_b\n", "`POST /endpoint_b\nAuthorization: Bearer \\" + SECRET + "\n");
  /* modes renamed offline/online → dev/prod in the markup and script only (not
     the stylesheet, so CSS keyed on literal mode names would fail the color test);
     onlineNote is a schema key, keep it */
  const cut = h.indexOf("</head>");
  let body = sub(h.slice(cut), "onlineNote", "\u0000NOTE\u0000", true);
  for(const [a, b] of [["offline","dev"],["Offline","Dev"],["OFFLINE","DEV"],["online","prod"],["Online","Prod"]]) body = sub(body, a, b, true);
  h = h.slice(0, cut) + sub(body, "\u0000NOTE\u0000", "onlineNote", true);
  h = h.replace(/\{\{([A-Z0-9_]+)\}\}/g, (m, k)=>FILL[k] !== undefined ? FILL[k] : (/TITLE$/.test(k) ? "Send " + k.split("_")[1].toLowerCase() + " step " + k.split("_")[3] : m));
  assert.ok(!/\{\{[A-Z0-9_]+\}\}/.test(h), "fixture: unfilled placeholder left");
  return h;
}

/* Grounded variant: SOURCE set, every node and step cites a file except one
   node (seed) and one step (the 3rd in source order) marked as assumed. */
const REPO = "https://github.com/acme/shop";
const COMMIT = "3f2c1ab9d0e4";
function buildGrounded(fixture){
  let h = sub(fixture, 'repo: "",\n  commit: "",', `repo: "${REPO}",\n  commit: "${COMMIT}",`);
  for(const id of ["user","orch","embed","vector","llm"]) h = sub(h, `data-id="${id}"`, `data-id="${id}" data-src="services/${id}/main.py:1-40"`);
  h = sub(h, 'data-id="seed"', 'data-id="seed" data-assumed="not found in the repo"');
  let n = 0;
  h = h.replace(/\n(\s*)from:"/g, (m, ind)=>{
    n++;
    return n === 3 ? `\n${ind}assumed:"inferred from the README", from:"` : `\n${ind}src:"app/flows.py:${n * 10}-${n * 10 + 5}", from:"`;
  });
  assert.ok(n >= 4, "grounded fixture: steps not found");
  return h;
}

module.exports = { FILL, LONG_LINE, SECRET, sub, buildFixture, buildGrounded, REPO, COMMIT };
