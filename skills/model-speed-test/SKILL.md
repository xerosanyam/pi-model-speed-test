---
name: model-speed-test
description: Benchmark and compare the response latency of models scoped in Pi, inspect cached results, and explain what the measurements mean. Use when the user asks which scoped Pi model is fastest, requests a model latency test, or mentions /speed-test.
license: MIT
compatibility: Requires Pi with the pi-model-speed-test extension installed and explicit models configured through /scoped-models or enabledModels.
---

# Model Speed Test

Use the extension command to benchmark the models currently configured in Pi's explicit model scope:

```text
/speed-test
```

To inspect the most recent results without sending model requests:

```text
/speed-test cached
```

## Interpretation

- The test measures end-to-end latency for a tiny identical prompt.
- Every run sends one real request per scoped model.
- Minimal reasoning is used to reduce cost and make the comparison consistent.
- Provider queues, rate limits, network conditions, and cold starts can change the winner.
- The result does not measure coding quality, long-output throughput, or latency at higher reasoning levels.
- Prefer several runs at different times before making a permanent routing decision.
