import http from "k6/http";
import { check, sleep } from "k6";
import { Counter, Rate, Trend } from "k6/metrics";

const TARGET_URL = __ENV.TARGET_URL || "http://litellm:4000";
const API_KEY    = __ENV.API_KEY    || "sk-litellm-master-key-change-me";
const VUS        = parseInt(__ENV.VUS || "10");
const DURATION   = __ENV.DURATION   || "2m";

export const options = {
  scenarios: {
    ramp_up: {
      executor: "ramping-vus",
      startVUs: 1,
      stages: [
        { duration: "30s", target: VUS },
        { duration: DURATION, target: VUS },
        { duration: "20s", target: 0 },
      ],
    },
  },
  thresholds: {
    http_req_duration: ["p(95)<60000"],
    http_req_failed: ["rate<0.05"],
  },
};

const llama32_duration = new Trend("llama32_duration_ms", true);
const phi3_duration    = new Trend("phi3_duration_ms", true);
const llama32_errors   = new Counter("llama32_errors");
const phi3_errors      = new Counter("phi3_errors");
const success_rate     = new Rate("success_rate");

const PROMPTS = [
  "Reply in one sentence: What is Kubernetes?",
  "Reply in one sentence: What is a large language model?",
  "Reply in one sentence: What is the capital of France?",
  "Reply in one sentence: What is 2 + 2?",
  "Reply in one sentence: What is Docker?",
];

function randomPrompt() {
  return PROMPTS[Math.floor(Math.random() * PROMPTS.length)];
}

function chatRequest(model, prompt) {
  const payload = JSON.stringify({
    model: model,
    messages: [{ role: "user", content: prompt }],
    max_tokens: 50,
    stream: false,
  });

  const params = {
    headers: {
      "Content-Type":  "application/json",
      "Authorization": `Bearer ${API_KEY}`,
    },
    timeout: "180s",
  };

  return http.post(`${TARGET_URL}/v1/chat/completions`, payload, params);
}

export default function () {
  const useModel = __VU % 2 === 0 ? "llama3.2" : "phi3";
  const prompt   = randomPrompt();
  const res      = chatRequest(useModel, prompt);

  const ok = check(res, {
    "status 200":         (r) => r.status === 200,
    "has choices":        (r) => {
      try {
        const body = JSON.parse(r.body);
        return body.choices && body.choices.length > 0;
      } catch { return false; }
    },
    "response not empty": (r) => r.body && r.body.length > 0,
  });

  success_rate.add(ok);

  if (useModel === "llama3.2") {
    llama32_duration.add(res.timings.duration);
    if (!ok) llama32_errors.add(1);
  } else {
    phi3_duration.add(res.timings.duration);
    if (!ok) phi3_errors.add(1);
  }

  sleep(1 + Math.random() * 2);
}

export function handleSummary(data) {
  const metrics = data.metrics;

  const summary = {
    test_config: {
      target_url:    TARGET_URL,
      virtual_users: VUS,
      duration:      DURATION,
    },
    results: {
      total_requests:   metrics.http_reqs?.values?.count || 0,
      failed_requests:  metrics.http_req_failed?.values?.passes || 0,
      success_rate_pct: ((metrics.success_rate?.values?.rate || 0) * 100).toFixed(2) + "%",
      http_req_duration: {
        p50_ms: (metrics.http_req_duration?.values?.["p(50)"] || 0).toFixed(0),
        p95_ms: (metrics.http_req_duration?.values?.["p(95)"] || 0).toFixed(0),
        p99_ms: (metrics.http_req_duration?.values?.["p(99)"] || 0).toFixed(0),
        avg_ms: (metrics.http_req_duration?.values?.avg || 0).toFixed(0),
      },
      llama32_latency_ms: {
        avg: (metrics.llama32_duration_ms?.values?.avg || 0).toFixed(0),
        p95: (metrics.llama32_duration_ms?.values?.["p(95)"] || 0).toFixed(0),
      },
      phi3_latency_ms: {
        avg: (metrics.phi3_duration_ms?.values?.avg || 0).toFixed(0),
        p95: (metrics.phi3_duration_ms?.values?.["p(95)"] || 0).toFixed(0),
      },
    },
    thresholds_passed: !data.thresholds || Object.values(data.thresholds).every(t => !t.ok === false),
  };

  console.log("\n=== LOAD TEST SUMMARY ===");
  console.log(JSON.stringify(summary, null, 2));

  return {
    stdout:                   JSON.stringify(summary, null, 2),
    "load-test-results.json": JSON.stringify(summary, null, 2),
  };
}
