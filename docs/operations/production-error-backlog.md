# MIU Production Error Backlog

Automated static-first production findings. Entries are deduplicated by fingerprint. `urgent` means production-breaking; `relevant` means actionable but not currently breaking production.
Updated 2026-08-10 for the upscale completion-rate recovery.

## Closed findings — mitigation implemented locally

### 2026-08-06T20:08:21+00:00 — `miu-228e9c035d1ccf8f` — relevant

- **Signature:** `worker-myimageupscaler-status-exceededMemory`
- **Count/window:** 20 in the sampled window
- **Evidence:** `{"count_15m": 1, "count_3h": 20, "live_health": {"api_health": {"latency_ms": 1198, "status": 200}, "homepage": {"latency_ms": 343, "status": 200}}, "rate_15m": 0.00424, "rate_3h": 0.00551, "requests_15m": 236, "requests_3h": 3628}`
- **Assessment:** 20 memory-limit failures in 3 hours at 0.55% of requests; health endpoints remain successful.
- **Resolution:** The client now enforces the tier byte ceiling before upload, including the quick-path early return.
- **Status:** Closed — mitigation implemented locally; post-deploy verification pending

### 2026-08-07T17:39:26+00:00 — `miu-228e9c035d1ccf8f` — relevant

- **Signature:** `worker-myimageupscaler-status-exceededMemory`
- **Count/window:** 41 in the sampled window
- **Evidence:** `{"count_15m": 20, "count_3h": 41, "live_health": {"api_health": {"latency_ms": 1209, "status": 200}, "homepage": {"latency_ms": 1398, "status": 200}}, "rate_15m": 0.0597, "rate_3h": 0.01484, "requests_15m": 335, "requests_3h": 2762}`
- **Assessment:** 41 failures in 2,762 requests over 3h, including 20 in the last 15m, with homepage and API health returning 200.
- **Resolution:** The client now enforces the tier byte ceiling before upload, including the quick-path early return.
- **Status:** Closed — mitigation implemented locally; post-deploy verification pending

### 2026-08-07T18:40:19+00:00 — `miu-228e9c035d1ccf8f` — relevant

- **Signature:** `worker-myimageupscaler-status-exceededMemory`
- **Count/window:** 83 in the sampled window
- **Evidence:** `{"count_15m": 15, "count_3h": 83, "live_health": {"api_health": {"latency_ms": 1272, "status": 200}, "homepage": {"latency_ms": 1392, "status": 200}}, "rate_15m": 0.11278, "rate_3h": 0.0267, "requests_15m": 133, "requests_3h": 3109}`
- **Assessment:** 83 memory-limit failures in 3,109 requests over 3h, rising to 15/133 in 15m, while homepage and API health return 200.
- **Resolution:** The client now enforces the tier byte ceiling before upload, including the quick-path early return. A real 12MP PNG proof produced a 4.41MB upload under the 5MB free-tier ceiling.
- **Status:** Closed — mitigation implemented locally; post-deploy verification pending

### 2026-08-08T03:49:09+00:00 — `miu-228e9c035d1ccf8f` — relevant

- **Signature:** `worker-myimageupscaler-status-exceededMemory`
- **Count/window:** 60 in the sampled window
- **Evidence:** `{"count_15m": 0, "count_3h": 60, "live_health": {"api_health": {"latency_ms": 1151, "status": 200}, "homepage": {"latency_ms": 1309, "status": 200}}, "rate_15m": 0.0, "rate_3h": 0.01859, "requests_15m": 178, "requests_3h": 3228}`
- **Assessment:** 60 failures in 3,228 requests over 3h (1.86%), with healthy endpoints and none in the latest 15m.
- **Resolution:** The client now enforces the tier byte ceiling before upload, including the quick-path early return.
- **Status:** Closed — mitigation implemented locally; post-deploy verification pending

### 2026-08-08T07:56:45+00:00 — `miu-228e9c035d1ccf8f` — relevant

- **Signature:** `worker-myimageupscaler-status-exceededMemory`
- **Count/window:** 71 in the sampled window
- **Evidence:** `{"count_15m": 11, "count_3h": 71, "live_health": {"api_health": {"latency_ms": 1073, "status": 200}, "homepage": {"latency_ms": 1232, "status": 200}}, "rate_15m": 0.05263, "rate_3h": 0.02229, "requests_15m": 209, "requests_3h": 3185}`
- **Assessment:** 71/3185 failures in 3h and 11/209 in 15m despite healthy 200 endpoints; recurring memory pressure, not an outage.
- **Resolution:** The client now enforces the tier byte ceiling before upload, including the quick-path early return.
- **Status:** Closed — mitigation implemented locally; post-deploy verification pending

## Evidence boundary

The implementation and 12MP client proof are complete locally. A post-deploy three-hour
Cloudflare observation confirming `exceededMemory <= 0.1%` is still required; live
`wrangler tail` was blocked in this lane because `CLOUDFLARE_API_TOKEN` was not
available. Do not treat the pre-fix rates above as a post-deploy measurement.

### 2026-08-11T10:09:12+00:00 — `miu-228e9c035d1ccf8f` — relevant

- **Signature:** `worker-myimageupscaler-status-exceededMemory`
- **Count/window:** 35 in the sampled window
- **Evidence:** `{"count_15m": 3, "count_3h": 35, "live_health": {"api_health": {"latency_ms": 1013, "status": 200}, "homepage": {"latency_ms": 1276, "status": 200}}, "rate_15m": 0.03797, "rate_3h": 0.01502, "requests_15m": 79, "requests_3h": 2330}`
- **Assessment:** 35 memory failures in 2,330 requests over 3 hours, rising to 3 in 79 recently, while homepage and API health remain 200.
- **Next action:** Inspect high-memory inputs and worker limits, add safeguards, and monitor the failure rate.
- **Status:** Open

### 2026-08-15T22:15:20+00:00 — `miu-228e9c035d1ccf8f` — relevant

- **Signature:** `worker-myimageupscaler-status-exceededMemory`
- **Count/window:** 39 in the sampled window
- **Evidence:** `{"count_15m": 16, "count_3h": 39, "live_health": {"api_health": {"latency_ms": 1150, "status": 200}, "homepage": {"latency_ms": 1608, "status": 200}}, "rate_15m": 0.1203, "rate_3h": 0.02057, "requests_15m": 133, "requests_3h": 1896}`
- **Assessment:** 39 errors in 3h (2.1% of 1,896 requests) and 16 in the last 15m (12.0%), while endpoints remain healthy.
- **Next action:** Investigate worker memory usage and request sizes, then monitor the error rate after mitigation.
- **Status:** Open

### 2026-08-16T05:22:40+00:00 — `miu-228e9c035d1ccf8f` — relevant

- **Signature:** `worker-myimageupscaler-status-exceededMemory`
- **Count/window:** 42 in the sampled window
- **Evidence:** `{"count_15m": 5, "count_3h": 42, "live_health": {"api_health": {"latency_ms": 1474, "status": 200}, "homepage": {"latency_ms": 2130, "status": 200}}, "rate_15m": 0.04202, "rate_3h": 0.0167, "requests_15m": 119, "requests_3h": 2515}`
- **Assessment:** 42 memory failures in 2,515 requests over 3h, rising to 4.2% in 15m; endpoints remain healthy.
- **Next action:** Inspect affected image sizes and worker memory limits, then reproduce and tune or constrain workloads.
- **Status:** Open

### 2026-08-16T16:33:10+00:00 — `miu-228e9c035d1ccf8f` — relevant

- **Signature:** `worker-myimageupscaler-status-exceededMemory`
- **Count/window:** 48 in the sampled window
- **Evidence:** `{"count_15m": 3, "count_3h": 48, "live_health": {"api_health": {"latency_ms": 1236, "status": 200}, "homepage": {"latency_ms": 2134, "status": 200}}, "rate_15m": 0.01345, "rate_3h": 0.01564, "requests_15m": 223, "requests_3h": 3070}`
- **Assessment:** 48 memory-exceeded failures in 3h across 3070 requests while health checks remain 200.
- **Next action:** Inspect worker memory limits, image-size distribution, and failing jobs; add mitigation if needed.
- **Status:** Open

### 2026-08-22T09:14:00+00:00 — `miu-228e9c035d1ccf8f` — relevant

- **Signature:** `worker-myimageupscaler-status-exceededMemory`
- **Count/window:** 14 in the sampled window
- **Evidence:** `{"count_15m": 1, "count_3h": 14, "live_health": {"api_health": {"latency_ms": 1104, "status": 200}, "homepage": {"latency_ms": 1476, "status": 200}}, "rate_15m": 0.0068, "rate_3h": 0.00614, "requests_15m": 147, "requests_3h": 2280}`
- **Assessment:** 14 memory exceedances in 2,280 requests over 3h (0.61%), including 1 in the last 15m, while endpoints remain healthy.
- **Next action:** Investigate affected image sizes and worker memory limits, then backlog a targeted fix.
- **Status:** Open

### 2026-08-23T01:31:03+00:00 — `miu-228e9c035d1ccf8f` — relevant

- **Signature:** `worker-myimageupscaler-status-exceededMemory`
- **Count/window:** 19 in the sampled window
- **Evidence:** `{"count_15m": 1, "count_3h": 19, "live_health": {"api_health": {"latency_ms": 1271, "status": 200}, "homepage": {"latency_ms": 1622, "status": 200}}, "rate_15m": 0.00495, "rate_3h": 0.0059, "requests_15m": 202, "requests_3h": 3223}`
- **Assessment:** 19 exceeded-memory events across 3,223 requests in 3h (0.59%), with healthy HTTP 200 endpoints and no broad outage.
- **Next action:** Inspect affected image sizes and worker memory limits, then tune or cap workloads and monitor recurrence.
- **Status:** Open

### 2026-08-23T12:42:51+00:00 — `miu-228e9c035d1ccf8f` — relevant

- **Signature:** `worker-myimageupscaler-status-exceededMemory`
- **Count/window:** 39 in the sampled window
- **Evidence:** `{"count_15m": 2, "count_3h": 39, "live_health": {"api_health": {"latency_ms": 1004, "status": 200}, "homepage": {"latency_ms": 1408, "status": 200}}, "rate_15m": 0.00637, "rate_3h": 0.01461, "requests_15m": 314, "requests_3h": 2670}`
- **Assessment:** 39 exceeded-memory errors in 3h (1.46%) recur while health endpoints remain up.
- **Next action:** Inspect worker memory usage and workload sizes, then tune limits or batching.
- **Status:** Open

### 2026-08-25T03:21:54+00:00 — `miu-228e9c035d1ccf8f` — relevant

- **Signature:** `worker-myimageupscaler-status-exceededMemory`
- **Count/window:** 11 in the sampled window
- **Evidence:** `{"count_15m": 0, "count_3h": 11, "live_health": {"api_health": {"latency_ms": 1244, "status": 200}, "homepage": {"latency_ms": 2403, "status": 200}}, "rate_15m": 0.0, "rate_3h": 0.00542, "requests_15m": 112, "requests_3h": 2029}`
- **Assessment:** 11 memory-limit failures in 3 hours at a 0.54% rate, with healthy endpoints and no failures in the last 15 minutes.
- **Next action:** Review worker memory usage and limits, then reproduce and mitigate the failing workload.
- **Status:** Open

### 2026-08-25T04:22:56+00:00 — `miu-228e9c035d1ccf8f` — relevant

- **Signature:** `worker-myimageupscaler-status-exceededMemory`
- **Count/window:** 30 in the sampled window
- **Evidence:** `{"count_15m": 19, "count_3h": 30, "live_health": {"api_health": {"latency_ms": 1322, "status": 200}, "homepage": {"latency_ms": 929, "status": 200}}, "rate_15m": 0.06507, "rate_3h": 0.01197, "requests_15m": 292, "requests_3h": 2507}`
- **Assessment:** 30 failures in 2,507 requests over 3 hours, rising to 19 in 292 requests over 15 minutes; endpoints remain healthy.
- **Next action:** Investigate worker memory usage and request-size patterns, then tune limits or processing.
- **Status:** Open

### 2026-08-28T03:34:53+00:00 — `miu-228e9c035d1ccf8f` — relevant

- **Signature:** `worker-myimageupscaler-status-exceededMemory`
- **Count/window:** 23 in the sampled window
- **Evidence:** `{"count_15m": 4, "count_3h": 23, "live_health": {"api_health": {"latency_ms": 861, "status": 200}, "homepage": {"latency_ms": 874, "status": 200}}, "rate_15m": 0.0226, "rate_3h": 0.01343, "requests_15m": 177, "requests_3h": 1712}`
- **Assessment:** 23 exceeded-memory errors across 1712 requests in 3h, rising to 4 of 177 in 15m, while health checks remain 200.
- **Next action:** Investigate worker memory usage and input-size patterns, then tune limits or processing before the failure rate grows.
- **Status:** Open

### 2026-08-28T05:36:59+00:00 — `miu-fb691e9458f01b78` — relevant

- **Signature:** `endpoint-homepage-status-500`
- **Count/window:** 1 in the sampled window
- **Evidence:** `{"latency_ms": 1079, "status": 500}`
- **Assessment:** Homepage returned 500 once while API health is 200 and workers are succeeding; no evidence of broad outage.
- **Next action:** Investigate the homepage 500 and add a regression check.
- **Status:** Open

### 2026-08-28T19:51:24+00:00 — `miu-228e9c035d1ccf8f` — relevant

- **Signature:** `worker-myimageupscaler-status-exceededMemory`
- **Count/window:** 18 in the sampled window
- **Evidence:** `{"count_15m": 6, "count_3h": 18, "live_health": {"api_health": {"latency_ms": 1430, "status": 200}, "homepage": {"latency_ms": 1027, "status": 200}}, "rate_15m": 0.01818, "rate_3h": 0.01002, "requests_15m": 330, "requests_3h": 1796}`
- **Assessment:** 18 of 1,796 jobs failed from exceeded memory (1.0%), including 6 in the last 15 minutes, while health endpoints remain 200.
- **Next action:** Inspect failing image sizes and worker memory limits, then monitor the failure rate after mitigation.
- **Status:** Open

### 2026-08-29T17:13:46+00:00 — `miu-228e9c035d1ccf8f` — relevant

- **Signature:** `worker-myimageupscaler-status-exceededMemory`
- **Count/window:** 26 in the sampled window
- **Evidence:** `{"count_15m": 2, "count_3h": 26, "live_health": {"api_health": {"latency_ms": 433, "status": 200}, "homepage": {"latency_ms": 1148, "status": 200}}, "rate_15m": 0.01258, "rate_3h": 0.0121, "requests_15m": 159, "requests_3h": 2148}`
- **Assessment:** 26 exceededMemory errors occurred in 3h and persisted in the last 15m, but homepage and API health both return 200.
- **Next action:** Inspect oversized inputs and worker memory usage, then implement targeted mitigation and alerting.
- **Status:** Open

### 2026-08-30T17:36:09+00:00 — `miu-228e9c035d1ccf8f` — relevant

- **Signature:** `worker-myimageupscaler-status-exceededMemory`
- **Count/window:** 20 in the sampled window
- **Evidence:** `{"count_15m": 0, "count_3h": 20, "live_health": {"api_health": {"latency_ms": 436, "status": 200}, "homepage": {"latency_ms": 1026, "status": 200}}, "rate_15m": 0.0, "rate_3h": 0.00621, "requests_15m": 87, "requests_3h": 3223}`
- **Assessment:** 20 exceeded-memory errors occurred at a 0.62% rate while endpoints and recent workers remain healthy; not an outage.
- **Next action:** Review failed image sizes and worker memory limits, then tune or cap resource-heavy jobs.
- **Status:** Open

### 2026-08-31T17:57:00+00:00 — `miu-228e9c035d1ccf8f` — relevant

- **Signature:** `worker-myimageupscaler-status-exceededMemory`
- **Count/window:** 21 in the sampled window
- **Evidence:** `{"count_15m": 8, "count_3h": 21, "live_health": {"api_health": {"latency_ms": 285, "status": 200}, "homepage": {"latency_ms": 97, "status": 200}}, "rate_15m": 0.02057, "rate_3h": 0.0064, "requests_15m": 389, "requests_3h": 3283}`
- **Assessment:** 21 failures in 3 hours (0.64%) and 8 in 15 minutes (2.06%) while homepage and API health remain 200.
- **Next action:** Inspect failing image workloads and worker memory limits, then add regression coverage or tuning.
- **Status:** Open

### 2026-09-01T06:08:46+00:00 — `miu-228e9c035d1ccf8f` — relevant

- **Signature:** `worker-myimageupscaler-status-exceededMemory`
- **Count/window:** 23 in the sampled window
- **Evidence:** `{"count_15m": 0, "count_3h": 23, "live_health": {"api_health": {"latency_ms": 325, "status": 200}, "homepage": {"latency_ms": 136, "status": 200}}, "rate_15m": 0.0, "rate_3h": 0.01513, "requests_15m": 164, "requests_3h": 1520}`
- **Assessment:** 23 exceeded-memory failures among 1,520 requests over 3h (1.5%), with none in the last 15m; endpoints remain healthy.
- **Next action:** Investigate high-memory request patterns and worker limits, then add targeted monitoring.
- **Status:** Open

### 2026-09-01T16:17:49+00:00 — `miu-228e9c035d1ccf8f` — relevant

- **Signature:** `worker-myimageupscaler-status-exceededMemory`
- **Count/window:** 23 in the sampled window
- **Evidence:** `{"count_15m": 6, "count_3h": 23, "live_health": {"api_health": {"latency_ms": 1222, "status": 200}, "homepage": {"latency_ms": 190, "status": 200}}, "rate_15m": 0.02055, "rate_3h": 0.00852, "requests_15m": 292, "requests_3h": 2698}`
- **Assessment:** 23 exceeded-memory errors in 3h (0.85%; 6 in 15m) while health endpoints remain 200.
- **Next action:** Investigate affected image sizes and worker memory limits, then tune processing or capacity.
- **Status:** Open

### 2026-09-01T21:22:42+00:00 — `miu-228e9c035d1ccf8f` — relevant

- **Signature:** `worker-myimageupscaler-status-exceededMemory`
- **Count/window:** 40 in the sampled window
- **Evidence:** `{"count_15m": 7, "count_3h": 40, "live_health": {"api_health": {"latency_ms": 329, "status": 200}, "homepage": {"latency_ms": 1307, "status": 200}}, "rate_15m": 0.01857, "rate_3h": 0.01713, "requests_15m": 377, "requests_3h": 2335}`
- **Assessment:** 40 of 2335 requests (1.7%) exceeded memory in 3h while homepage and API health remain 200.
- **Next action:** Investigate oversized inputs and worker memory limits, then add regression monitoring.
- **Status:** Open

### 2026-09-02T11:36:06+00:00 — `miu-228e9c035d1ccf8f` — relevant

- **Signature:** `worker-myimageupscaler-status-exceededMemory`
- **Count/window:** 19 in the sampled window
- **Evidence:** `{"count_15m": 4, "count_3h": 19, "live_health": {"api_health": {"latency_ms": 1301, "status": 200}, "homepage": {"latency_ms": 392, "status": 200}}, "rate_15m": 0.02817, "rate_3h": 0.01015, "requests_15m": 142, "requests_3h": 1871}`
- **Assessment:** 19 of 1871 requests failed in 3h (1.02%), rising to 4 of 142 in 15m (2.82%), while endpoints remain healthy.
- **Next action:** Inspect failing image workloads and worker memory usage, then optimize or adjust limits.
- **Status:** Open

### 2026-09-02T16:41:55+00:00 — `miu-228e9c035d1ccf8f` — relevant

- **Signature:** `worker-myimageupscaler-status-exceededMemory`
- **Count/window:** 77 in the sampled window
- **Evidence:** `{"count_15m": 22, "count_3h": 77, "live_health": {"api_health": {"latency_ms": 397, "status": 200}, "homepage": {"latency_ms": 117, "status": 200}}, "rate_15m": 0.07971, "rate_3h": 0.02631, "requests_15m": 276, "requests_3h": 2927}`
- **Assessment:** 77 exceeded-memory errors in 3h (2.6%), rising to 8.0% in the last 15m, while endpoints remain healthy.
- **Next action:** Inspect worker memory usage and job-size limits, then monitor whether the recent error-rate increase persists.
- **Status:** Open

### 2026-09-03T02:48:39+00:00 — `miu-228e9c035d1ccf8f` — relevant

- **Signature:** `worker-myimageupscaler-status-exceededMemory`
- **Count/window:** 28 in the sampled window
- **Evidence:** `{"count_15m": 15, "count_3h": 28, "live_health": {"api_health": {"latency_ms": 264, "status": 200}, "homepage": {"latency_ms": 1344, "status": 200}}, "rate_15m": 0.04451, "rate_3h": 0.01416, "requests_15m": 337, "requests_3h": 1977}`
- **Assessment:** 28 of 1,977 requests failed from exceeded memory over 3h, rising to 15 of 337 in 15m, while health endpoints remain available.
- **Next action:** Inspect failed inputs and worker memory usage, then tune limits or processing safeguards.
- **Status:** Open

### 2026-09-03T12:56:49+00:00 — `miu-228e9c035d1ccf8f` — relevant

- **Signature:** `worker-myimageupscaler-status-exceededMemory`
- **Count/window:** 43 in the sampled window
- **Evidence:** `{"count_15m": 0, "count_3h": 43, "live_health": {"api_health": {"latency_ms": 331, "status": 200}, "homepage": {"latency_ms": 175, "status": 200}}, "rate_15m": 0.0, "rate_3h": 0.01985, "requests_15m": 136, "requests_3h": 2166}`
- **Assessment:** 43 memory-limit failures in 2166 requests over 3h, but zero in the last 15m and healthy endpoints.
- **Next action:** Inspect workload memory usage and optimize or raise limits after reproducing the failures.
- **Status:** Open

### 2026-09-04T04:09:46+00:00 — `miu-228e9c035d1ccf8f` — relevant

- **Signature:** `worker-myimageupscaler-status-exceededMemory`
- **Count/window:** 57 in the sampled window
- **Evidence:** `{"count_15m": 7, "count_3h": 57, "live_health": {"api_health": {"latency_ms": 239, "status": 200}, "homepage": {"latency_ms": 1271, "status": 200}}, "rate_15m": 0.09333, "rate_3h": 0.02941, "requests_15m": 75, "requests_3h": 1938}`
- **Assessment:** 57 exceeded-memory errors in 1,938 requests over 3h, including 7 in the last 15m, while health endpoints remain operational.
- **Next action:** Investigate worker memory limits and workload sizes, then monitor the failure rate.
- **Status:** Open

### 2026-09-04T05:16:35+00:00 — `miu-228e9c035d1ccf8f` — relevant

- **Signature:** `worker-myimageupscaler-status-exceededMemory`
- **Count/window:** 118 in the sampled window
- **Evidence:** `{"count_15m": 9, "count_3h": 118, "live_health": {"api_health": {"latency_ms": 209, "status": 200}, "homepage": {"latency_ms": 179, "status": 200}}, "rate_15m": 0.03051, "rate_3h": 0.04574, "requests_15m": 295, "requests_3h": 2580}`
- **Assessment:** 118 memory-exceeded errors in 2,580 requests over 3 hours, with 9 more in the last 15 minutes, while health endpoints remain 200.
- **Next action:** Inspect affected image workloads and worker memory limits, then reproduce and tune or cap resource usage.
- **Status:** Open

### 2026-09-10T18:33:40+00:00 — `miu-228e9c035d1ccf8f` — relevant

- **Signature:** `worker-myimageupscaler-status-exceededMemory`
- **Count/window:** 14 in the sampled window
- **Evidence:** `{"count_15m": 0, "count_3h": 14, "live_health": {"api_health": {"latency_ms": 1348, "status": 200}, "homepage": {"latency_ms": 322, "status": 200}}, "rate_15m": 0.0, "rate_3h": 0.00245, "requests_15m": 361, "requests_3h": 5711}`
- **Assessment:** 14 exceededMemory events across 5,711 requests in 3 hours (0.245%), with none in the last 15 minutes and healthy 200-status endpoints.
- **Next action:** Investigate worker memory usage and limits, then add a backlog fix with regression monitoring.
- **Status:** Open

### 2026-09-10T23:40:27+00:00 — `miu-228e9c035d1ccf8f` — relevant

- **Signature:** `worker-myimageupscaler-status-exceededMemory`
- **Count/window:** 23 in the sampled window
- **Evidence:** `{"count_15m": 0, "count_3h": 23, "live_health": {"api_health": {"latency_ms": 1431, "status": 200}, "homepage": {"latency_ms": 234, "status": 200}}, "rate_15m": 0.0, "rate_3h": 0.0069, "requests_15m": 216, "requests_3h": 3335}`
- **Assessment:** 23 failures in 3h out of 3335 requests (0.69%), with zero in the last 15m and healthy endpoints.
- **Next action:** Investigate affected inputs and worker memory limits, then add targeted mitigation and monitoring.
- **Status:** Open

### 2026-09-10 — Worker secret allowlist gap — 11 server variables never reached production

- **Signature:** `POST/GET /api/blog/posts*` → `500 INTERNAL_ERROR "Server configuration error"` (from `lib/middleware/blogApiAuth.ts:52`); the other ten fail silently.
- **Evidence:** `no key → 401`, `any key → 500`, `/api/health → 200` — the auth layer works, then `serverEnv.BLOG_API_KEY` is empty. `gcloud secrets versions access latest --secret=myimageupscaler-api-prod` shows `BLOG_API_KEY` present and non-empty, while `wrangler secret list --name myimageupscaler` returned only 16 secrets and `wrangler.json` declares zero `vars`.
- **Root cause:** Server-side `process.env` is a **runtime** lookup on the Worker — Next.js inlines only `NEXT_PUBLIC_*` at build time. `scripts/deploy/steps/05-secrets.sh` uploads from an explicit allowlist, and 11 runtime-consumed variables were missing from it, so each resolved to its zod default (`''`) in production. Only `BLOG_API_KEY` surfaced as an error; the rest degrade with no log line.
- **Blast radius (all confirmed present in the prod secret, absent from the Worker):**
  - `BLOG_API_KEY` — entire blog admin API dead (`500` on every authenticated route). This is what blocked the SEO Recovery PRD 3 editorial work.
  - `GA4_API_SECRET` — `trackGA4ServerEvent` returns early at `analyticsService.ts:340`, so **every server-side GA4 conversion was dropped, including Stripe purchases**. PRD 2's funnel could not have worked in production.
  - `AMPLITUDE_SECRET_KEY` — cohort and dashboard queries
  - `INDEXNOW_KEY` — `/api/seo/indexnow`
  - `GSC_PRIVATE_KEY`, `GSC_SERVICE_ACCOUNT_EMAIL`, `GSC_SITE_URL` — `/api/cron/refresh-3kings-sitemap`
  - `OUTRANK_WEBHOOK_SECRET`, `OPENROUTER_API_KEY`, `CLOUDFLARE_API_TOKEN`, `STRIPE_ENGAGEMENT_DISCOUNT_COUPON_ID`
- **Why it stayed hidden:** `AMPLITUDE_API_KEY` was saved by its `NEXT_PUBLIC_` fallback (added deliberately — see `tests/unit/config/amplitude-env-fallback.unit.spec.ts`), and `serverEnv.ENV` falls back to `NODE_ENV`, so the obvious canaries kept working.
- **Fix:** all 11 added to the allowlist in `scripts/deploy/steps/05-secrets.sh`, guarded by `tests/unit/deploy/worker-secret-allowlist.unit.spec.ts`, which also asserts the deploy-only R2 S3 credentials are never uploaded to the Worker. Observed red (11 failures) before the fix, green after.
- **Next action:** Done — deployed 2026-09-10. Verified: Worker secrets 16 → 27 with all 11 present, R2 deploy-only credentials still absent, `GET /api/blog/posts` returns `200` with a key and `401` without. Remaining: confirm server-side GA4 conversions appear in GA4 now that `GA4_API_SECRET` reaches the Worker, and treat all pre-2026-09-10 GA4 conversion data as missing its server-side half.
- **Status:** Resolved (deployed 2026-09-10)

### 2026-09-12T16:22:06+00:00 — `miu-228e9c035d1ccf8f` — relevant

- **Signature:** `worker-myimageupscaler-status-exceededMemory`
- **Count/window:** 27 in the sampled window
- **Evidence:** `{"count_15m": 1, "count_3h": 27, "live_health": {"api_health": {"latency_ms": 1816, "status": 200}, "homepage": {"latency_ms": 250, "status": 200}}, "rate_15m": 0.0101, "rate_3h": 0.01172, "requests_15m": 99, "requests_3h": 2304}`
- **Assessment:** 27 of 2304 requests failed over 3h (1.17%), with 1 in 15m; health checks are 200 and 2255 requests succeeded.
- **Next action:** Investigate worker memory limits and oversized workloads, then add targeted monitoring or mitigation.
- **Status:** Open

### 2026-09-12T20:26:27+00:00 — `miu-228e9c035d1ccf8f` — relevant

- **Signature:** `worker-myimageupscaler-status-exceededMemory`
- **Count/window:** 17 in the sampled window
- **Evidence:** `{"count_15m": 2, "count_3h": 17, "live_health": {"api_health": {"latency_ms": 307, "status": 200}, "homepage": {"latency_ms": 185, "status": 200}}, "rate_15m": 0.01316, "rate_3h": 0.00758, "requests_15m": 152, "requests_3h": 2242}`
- **Assessment:** 17 of 2242 requests failed with exceededMemory over 3 hours, but health checks are 200 and the service remains broadly usable.
- **Next action:** Investigate memory usage and request-size patterns, then add bounded memory protections or capacity.
- **Status:** Open

### 2026-09-13T13:42:14+00:00 — `miu-228e9c035d1ccf8f` — relevant

- **Signature:** `worker-myimageupscaler-status-exceededMemory`
- **Count/window:** 14 in the sampled window
- **Evidence:** `{"count_15m": 3, "count_3h": 14, "live_health": {"api_health": {"latency_ms": 1329, "status": 200}, "homepage": {"latency_ms": 153, "status": 200}}, "rate_15m": 0.02143, "rate_3h": 0.00567, "requests_15m": 140, "requests_3h": 2467}`
- **Assessment:** 14 exceeded-memory failures across 2467 requests in 3h (0.57%) and 3 of 140 in 15m, while health endpoints remain 200; production is operating.
- **Next action:** Review worker memory limits and failing inputs, then add rate-based monitoring.
- **Status:** Open

### 2026-09-13T19:48:13+00:00 — `miu-228e9c035d1ccf8f` — relevant

- **Signature:** `worker-myimageupscaler-status-exceededMemory`
- **Count/window:** 20 in the sampled window
- **Evidence:** `{"count_15m": 1, "count_3h": 20, "live_health": {"api_health": {"latency_ms": 604, "status": 200}, "homepage": {"latency_ms": 179, "status": 200}}, "rate_15m": 0.00943, "rate_3h": 0.01012, "requests_15m": 106, "requests_3h": 1976}`
- **Assessment:** 20 memory-exceeded failures in 1,976 requests over 3h with a similar current rate, while health remains good.
- **Next action:** Inspect failed inputs and worker memory limits, then reproduce and add mitigation or alerting.
- **Status:** Open

### 2026-09-15T14:31:42+00:00 — `miu-228e9c035d1ccf8f` — relevant

- **Signature:** `worker-myimageupscaler-status-exceededMemory`
- **Count/window:** 15 in the sampled window
- **Evidence:** `{"count_15m": 4, "count_3h": 15, "live_health": {"api_health": {"latency_ms": 1296, "status": 200}, "homepage": {"latency_ms": 165, "status": 200}}, "rate_15m": 0.01674, "rate_3h": 0.00829, "requests_15m": 239, "requests_3h": 1810}`
- **Assessment:** 15 memory-exceeded failures in 1,810 requests over 3 hours (0.83%) while health checks remain successful.
- **Next action:** Inspect affected image sizes and worker memory limits, then add mitigation or targeted retry handling.
- **Status:** Open

### 2026-09-15T18:35:10+00:00 — `miu-228e9c035d1ccf8f` — relevant

- **Signature:** `worker-myimageupscaler-status-exceededMemory`
- **Count/window:** 17 in the sampled window
- **Evidence:** `{"count_15m": 2, "count_3h": 17, "live_health": {"api_health": {"latency_ms": 445, "status": 200}, "homepage": {"latency_ms": 1230, "status": 200}}, "rate_15m": 0.0129, "rate_3h": 0.00819, "requests_15m": 155, "requests_3h": 2076}`
- **Assessment:** 17 exceededMemory errors in 2,076 requests over 3 hours while health endpoints remain 200 and most jobs succeed.
- **Next action:** Investigate memory usage and payload patterns, then tune limits or optimize the worker.
- **Status:** Open

### 2026-09-17T06:08:29+00:00 — `miu-228e9c035d1ccf8f` — relevant

- **Signature:** `worker-myimageupscaler-status-exceededMemory`
- **Count/window:** 14 in the sampled window
- **Evidence:** `{"count_15m": 0, "count_3h": 14, "live_health": {"api_health": {"latency_ms": 1351, "status": 200}, "homepage": {"latency_ms": 75, "status": 200}}, "rate_15m": 0.0, "rate_3h": 0.00663, "requests_15m": 222, "requests_3h": 2113}`
- **Assessment:** 14 memory-exceeded errors in 2,113 requests over 3h (0.663%), with none in the last 15m and healthy endpoints.
- **Next action:** Inspect affected payloads and worker memory limits, then add targeted monitoring and mitigation.
- **Status:** Open

### 2026-09-17T07:09:33+00:00 — `miu-228e9c035d1ccf8f` — relevant

- **Signature:** `worker-myimageupscaler-status-exceededMemory`
- **Count/window:** 30 in the sampled window
- **Evidence:** `{"count_15m": 1, "count_3h": 30, "live_health": {"api_health": {"latency_ms": 689, "status": 200}, "homepage": {"latency_ms": 66, "status": 200}}, "rate_15m": 0.003, "rate_3h": 0.01211, "requests_15m": 333, "requests_3h": 2478}`
- **Assessment:** 30 memory-exceeded failures occurred in 3 hours (1.21%), while endpoints remain healthy and the latest 15-minute rate is only 0.3%.
- **Next action:** Investigate oversized inputs and worker memory limits, then add a targeted alert or backlog fix.
- **Status:** Open

### 2026-09-17T12:14:21+00:00 — `miu-228e9c035d1ccf8f` — relevant

- **Signature:** `worker-myimageupscaler-status-exceededMemory`
- **Count/window:** 12 in the sampled window
- **Evidence:** `{"count_15m": 10, "count_3h": 12, "live_health": {"api_health": {"latency_ms": 485, "status": 200}, "homepage": {"latency_ms": 53, "status": 200}}, "rate_15m": 0.07692, "rate_3h": 0.00541, "requests_15m": 130, "requests_3h": 2220}`
- **Assessment:** 12 memory-exceeded errors across 2,220 requests in 3h while endpoints remain healthy; the recent spike is worth tracking but is not broadly disruptive.
- **Next action:** Review failed payloads and worker memory limits, then tune processing or resource allocation.
- **Status:** Open

### 2026-09-18T09:41:21+00:00 — `miu-228e9c035d1ccf8f` — relevant

- **Signature:** `worker-myimageupscaler-status-exceededMemory`
- **Count/window:** 12 in the sampled window
- **Evidence:** `{"count_15m": 0, "count_3h": 12, "live_health": {"api_health": {"latency_ms": 1247, "status": 200}, "homepage": {"latency_ms": 49, "status": 200}}, "rate_15m": 0.0, "rate_3h": 0.00478, "requests_15m": 270, "requests_3h": 2513}`
- **Assessment:** 12 exceeded-memory failures in 2,513 requests over 3h (0.48%), with none in the last 15m and healthy endpoints.
- **Next action:** Review affected job sizes and worker memory usage, then add a targeted alert or mitigation if reproducible.
- **Status:** Open

### 2026-09-19T15:13:37+00:00 — `miu-228e9c035d1ccf8f` — relevant

- **Signature:** `worker-myimageupscaler-status-exceededMemory`
- **Count/window:** 19 in the sampled window
- **Evidence:** `{"count_15m": 1, "count_3h": 19, "live_health": {"api_health": {"latency_ms": 769, "status": 200}, "homepage": {"latency_ms": 59, "status": 200}}, "rate_15m": 0.00719, "rate_3h": 0.00885, "requests_15m": 139, "requests_3h": 2147}`
- **Assessment:** 19 exceededMemory failures in 3h (~0.89%) while homepage and API health remain operational, so this is actionable but not urgent.
- **Next action:** Inspect memory headroom and failing image sizes, then tune worker limits or add request safeguards.
- **Status:** Open

### 2026-09-21T19:04:16+00:00 — `miu-228e9c035d1ccf8f` — relevant

- **Signature:** `worker-myimageupscaler-status-exceededMemory`
- **Count/window:** 23 in the sampled window
- **Evidence:** `{"count_15m": 0, "count_3h": 23, "live_health": {"api_health": {"latency_ms": 546, "status": 200}, "homepage": {"latency_ms": 73, "status": 200}}, "rate_15m": 0.0, "rate_3h": 0.00901, "requests_15m": 230, "requests_3h": 2552}`
- **Assessment:** 23 memory-exceeded failures in 3 hours (0.9% of 2,552 requests) while health checks remain successful and no failures occurred in the last 15 minutes.
- **Next action:** Inspect affected image sizes and worker memory usage, then reproduce and tune limits or processing.
- **Status:** Open

### 2026-09-22T10:25:18+00:00 — `miu-228e9c035d1ccf8f` — relevant

- **Signature:** `worker-myimageupscaler-status-exceededMemory`
- **Count/window:** 17 in the sampled window
- **Evidence:** `{"count_15m": 12, "count_3h": 17, "live_health": {"api_health": {"latency_ms": 1404, "status": 200}, "homepage": {"latency_ms": 119, "status": 200}}, "rate_15m": 0.04348, "rate_3h": 0.007, "requests_15m": 276, "requests_3h": 2427}`
- **Assessment:** 17 exceeded-memory failures in 2,427 requests over 3h, including 12 in the last 15m, while health endpoints remain operational.
- **Next action:** Investigate worker memory usage and recent workload changes; monitor the failure rate before adjusting limits.
- **Status:** Open

### 2026-09-26T02:51:40+00:00 — `miu-228e9c035d1ccf8f` — relevant

- **Signature:** `worker-myimageupscaler-status-exceededMemory`
- **Count/window:** 26 in the sampled window
- **Evidence:** `{"count_15m": 0, "count_3h": 26, "live_health": {"api_health": {"latency_ms": 1492, "status": 200}, "homepage": {"latency_ms": 102, "status": 200}}, "rate_15m": 0.0, "rate_3h": 0.0034, "requests_15m": 882, "requests_3h": 7644}`
- **Assessment:** 26 memory-limit failures in 7,644 requests over 3 hours (0.34%), with healthy endpoints and no failures in the last 15 minutes.
- **Next action:** Inspect affected workloads and memory usage, then optimize or raise the worker limit and monitor recurrence.
- **Status:** Open

### 2026-09-27T18:31:34+00:00 — `miu-228e9c035d1ccf8f` — relevant

- **Signature:** `worker-myimageupscaler-status-exceededMemory`
- **Count/window:** 18 in the sampled window
- **Evidence:** `{"count_15m": 3, "count_3h": 18, "live_health": {"api_health": {"latency_ms": 506, "status": 200}, "homepage": {"latency_ms": 54, "status": 200}}, "rate_15m": 0.01807, "rate_3h": 0.00586, "requests_15m": 166, "requests_3h": 3072}`
- **Assessment:** 18 exceeded-memory errors across 3,072 requests in 3 hours while homepage and API health remain normal.
- **Next action:** Review worker memory usage and limits, identify affected workloads, and tune or reproduce the failures.
- **Status:** Open

### 2026-09-28T12:49:36+00:00 — `miu-228e9c035d1ccf8f` — relevant

- **Signature:** `worker-myimageupscaler-status-exceededMemory`
- **Count/window:** 13 in the sampled window
- **Evidence:** `{"count_15m": 0, "count_3h": 13, "live_health": {"api_health": {"latency_ms": 580, "status": 200}, "homepage": {"latency_ms": 60, "status": 200}}, "rate_15m": 0.0, "rate_3h": 0.00503, "requests_15m": 121, "requests_3h": 2585}`
- **Assessment:** 13 failures in 2,585 requests over 3h (0.5%), with none in the last 15m and healthy endpoints.
- **Next action:** Inspect affected image sizes and worker memory limits, then reproduce and tune or cap resource-heavy jobs.
- **Status:** Open

### 2026-10-02T02:15:42+00:00 — `miu-228e9c035d1ccf8f` — relevant

- **Signature:** `worker-myimageupscaler-status-exceededMemory`
- **Count/window:** 11 in the sampled window
- **Evidence:** `{"count_15m": 1, "count_3h": 11, "live_health": {"api_health": {"latency_ms": 749, "status": 200}, "homepage": {"latency_ms": 82, "status": 200}}, "rate_15m": 0.00495, "rate_3h": 0.00574, "requests_15m": 202, "requests_3h": 1916}`
- **Assessment:** 11 exceeded-memory errors among 1,916 requests in 3 hours (~0.57%), with healthy endpoints and predominantly successful workers.
- **Next action:** Investigate memory usage and workload-size patterns, then tune limits or processing before monitoring the failure rate.
- **Status:** Open

### 2026-10-04T20:21:38+00:00 — `miu-228e9c035d1ccf8f` — relevant

- **Signature:** `worker-myimageupscaler-status-exceededMemory`
- **Count/window:** 14 in the sampled window
- **Evidence:** `{"count_15m": 5, "count_3h": 14, "live_health": {"api_health": {"latency_ms": 786, "status": 200}, "homepage": {"latency_ms": 1010, "status": 200}}, "rate_15m": 0.0303, "rate_3h": 0.00744, "requests_15m": 165, "requests_3h": 1882}`
- **Assessment:** 14 memory-exceeded errors in 3 hours, rising to 5 of 165 requests in 15 minutes; endpoints remain HTTP 200.
- **Next action:** Inspect failed inputs and worker memory limits, then tune limits or processing to prevent recurrence.
- **Status:** Open

### 2026-10-08T22:02:48+00:00 — `miu-228e9c035d1ccf8f` — relevant

- **Signature:** `worker-myimageupscaler-status-exceededMemory`
- **Count/window:** 11 in the sampled window
- **Evidence:** `{"count_15m": 0, "count_3h": 11, "live_health": {"api_health": {"latency_ms": 793, "status": 200}, "homepage": {"latency_ms": 1253, "status": 200}}, "rate_15m": 0.0, "rate_3h": 0.00608, "requests_15m": 263, "requests_3h": 1808}`
- **Assessment:** 11 of 1808 requests exceeded memory (0.61%), with zero events in the latest 15 minutes and both health checks returning 200.
- **Next action:** Inspect affected workloads and worker memory limits, then reproduce or tune resource handling.
- **Status:** Open

### 2026-10-09T23:27:39+00:00 — `miu-a940153292f3913a` — relevant

- **Signature:** `endpoint-api_health-status-503`
- **Count/window:** 1 in the sampled window
- **Evidence:** `{"latency_ms": 2462, "status": 503}`
- **Assessment:** The API health endpoint returned 503 once, but homepage status is 200 and workers have 205/205 recent successes.
- **Next action:** Investigate the API health dependency and monitor for repeated 503 responses.
- **Status:** Open

### 2026-10-12T14:35:42+00:00 — `miu-228e9c035d1ccf8f` — relevant

- **Signature:** `worker-myimageupscaler-status-exceededMemory`
- **Count/window:** 13 in the sampled window
- **Evidence:** `{"count_15m": 10, "count_3h": 13, "live_health": {"api_health": {"latency_ms": 823, "status": 200}, "homepage": {"latency_ms": 2808, "status": 200}}, "rate_15m": 0.06098, "rate_3h": 0.00549, "requests_15m": 164, "requests_3h": 2370}`
- **Assessment:** 13/2370 requests exceeded memory in 3h (0.55%), including 10/164 in the last 15m (6.1%), while endpoints remain healthy.
- **Next action:** Inspect recent jobs and worker memory limits/usage, then monitor whether the 15m error rate persists.
- **Status:** Open

### 2026-10-13T14:59:39+00:00 — `miu-228e9c035d1ccf8f` — relevant

- **Signature:** `worker-myimageupscaler-status-exceededMemory`
- **Count/window:** 12 in the sampled window
- **Evidence:** `{"count_15m": 0, "count_3h": 12, "live_health": {"api_health": {"latency_ms": 597, "status": 200}, "homepage": {"latency_ms": 1018, "status": 200}}, "rate_15m": 0.0, "rate_3h": 0.00417, "requests_15m": 288, "requests_3h": 2880}`
- **Assessment:** 12 memory errors in 2,880 requests over 3h (0.42%), with 0 in the last 15m and healthy 200 endpoints.
- **Next action:** Review affected request sizes and worker memory limits, then monitor recurrence.
- **Status:** Open

### 2026-10-14T08:37:59+00:00 — `miu-228e9c035d1ccf8f` — relevant

- **Signature:** `worker-myimageupscaler-status-exceededMemory`
- **Count/window:** 11 in the sampled window
- **Evidence:** `{"count_15m": 1, "count_3h": 11, "live_health": {"api_health": {"latency_ms": 792, "status": 200}, "homepage": {"latency_ms": 1313, "status": 200}}, "rate_15m": 0.00362, "rate_3h": 0.00446, "requests_15m": 276, "requests_3h": 2464}`
- **Assessment:** 11 exceeded-memory errors across 2464 requests in 3h (0.45%), with healthy 200 endpoints and no broad outage.
- **Next action:** Inspect affected inputs and worker memory limits, then add targeted mitigation or alerting if the rate persists.
- **Status:** Open

### 2026-11-05T02:22:19+00:00 — `miu-228e9c035d1ccf8f` — relevant

- **Signature:** `worker-myimageupscaler-status-exceededMemory`
- **Count/window:** 24 in the sampled window
- **Evidence:** `{"count_15m": 0, "count_3h": 24, "live_health": {"api_health": {"latency_ms": 671, "status": 200}, "homepage": {"latency_ms": 1106, "status": 200}}, "rate_15m": 0.0, "rate_3h": 0.00863, "requests_15m": 121, "requests_3h": 2782}`
- **Assessment:** 24 exceededMemory failures occurred at a 0.86% rate, while endpoints are healthy and the last 15 minutes had none.
- **Next action:** Investigate memory usage and failing workloads; monitor the error rate for escalation.
- **Status:** Open

### 2026-12-03T17:02:02+00:00 — `miu-228e9c035d1ccf8f` — relevant

- **Signature:** `worker-myimageupscaler-status-exceededMemory`
- **Count/window:** 10 in the sampled window
- **Evidence:** `{"count_15m": 0, "count_3h": 10, "live_health": {"api_health": {"latency_ms": 1345, "status": 200}, "homepage": {"latency_ms": 105, "status": 200}}, "rate_15m": 0.0, "rate_3h": 0.00274, "requests_15m": 191, "requests_3h": 3647}`
- **Assessment:** 10 memory errors in 3 hours across 3647 requests (0.274%), with zero in the last 15 minutes and healthy endpoints.
- **Next action:** Review affected image sizes and worker memory usage, then tune limits or processing before recurrence.
- **Status:** Open
