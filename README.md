# pi-model-speed-test

A [Pi](https://pi.dev) package that benchmarks your scoped models and displays the fastest model in Pi's footer.

## Features

- Benchmarks the models configured in `enabledModels`
- Sends the same tiny prompt to every model in parallel
- Uses minimal reasoning and measures end-to-end response latency
- Runs automatically when the cached result is more than 24 hours old
- Keeps startup non-blocking while a benchmark runs
- Supports global and trusted project-local model scopes
- Limits automatic tests to 10 matched models

> Each benchmark sends one real request per scoped model. Results reflect current endpoint latency and provider load, not model quality or sustained token throughput.

## Install

From GitHub:

```bash
pi install git:github.com/xerosanyam/pi-model-speed-test
```

Or, after an npm release:

```bash
pi install npm:pi-model-speed-test
```

Restart Pi after installation.

## Usage

```text
/speed-test          Run a fresh benchmark
/speed-test cached   Show the latest cached benchmark
```

The fastest successful result appears in the footer, for example:

```text
⚡ gpt-5.6-sol: 1.2s
```

Configure the tested models with Pi's `/scoped-models` command or `enabledModels` in `~/.pi/agent/settings.json`:

```json
{
  "enabledModels": [
    "anthropic/claude-haiku-4-5",
    "openai-codex/gpt-5.4-mini",
    "opencode/deepseek-v4-flash-free"
  ]
}
```

Exact model IDs and glob patterns are supported. Thinking suffixes such as `:high` are ignored by the benchmark; all requests use minimal reasoning for a low-cost latency comparison.

## Cache

Results are stored in:

```text
~/.pi/agent/model-speed-test.json
```

Set `PI_CODING_AGENT_DIR` if you use a custom Pi configuration directory.

## Development

```bash
npm run check
npm run pack:check
```

Install a local checkout:

```bash
pi install /absolute/path/to/pi-model-speed-test
```

## License

MIT
