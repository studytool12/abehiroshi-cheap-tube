// v1.98 回帰テスト: visitorData 再試行が Worker player に入っていること
import { readFileSync } from "node:fs";
const src = readFileSync(new URL("../cloudflare-worker/src/index.js", import.meta.url), "utf8");
let pass = 0, fail = 0;
const check = (name, cond) => { cond ? pass++ : fail++; console.log(cond ? "PASS" : "FAIL", name); };
check("fetchYtVisitorData defined", src.includes("async function fetchYtVisitorData(env)"));
check("visitor_id endpoint", src.includes("youtubei/v1/visitor_id"));
check("KV cache 1h", src.includes('env.ABE_CACHE.put("yt_visitor_data", vd, { expirationTtl: 3600 })'));
check("visitor retry only after double failure", src.includes('if (!attempt.data && !notFoundSeen) {\n    const visitorData'));
check("X-Goog-Visitor-Id header", src.includes('"X-Goog-Visitor-Id": visitorData'));
check("source label", src.includes('source = "self-worker-visitor"'));
check("fresh 30min for visitor", src.includes('source === "self-worker-visitor" ? { freshSeconds: 30 * 60 }') || src.includes('|| source === "self-worker-visitor"'));
check("validatePlayer reused (no degraded cache)", src.includes("raceYtHosts(YT_PLAYER_HOSTS, visitorBody, validatePlayer"));
console.log(`${pass}/${pass + fail} PASS`);
process.exit(fail ? 1 : 0);
