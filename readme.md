# TPS Meter

**Version 1.2.0 · Stable · Source-available for noncommercial use**

Local models can feel fast or slow for reasons that are hard to compare: model size, hardware, context length, and server settings all affect response time. TPS Meter puts those measurements in a small browser popup, so you can test your own setup and make informed choices rather than relying on someone else's benchmark.

![TPS Meter benchmark popup with illustrative example values](screenshots/bench.png)

*The screenshot shows illustrative values, not a measured result.*

## What it does

TPS Meter is a Manifest V3 browser extension for measuring output throughput from Ollama, LM Studio, llama.cpp's `llama-server`, and compatible custom endpoints. Enter a prompt, select a model, and watch the response stream. When the request completes, the popup shows tokens per second (TPS), time to first text, output-token count, and elapsed time.

- **Bench:** Measure a single model with your own prompt and output limit.
- **RAG Bench:** Load a PDF or TXT file and benchmark a question with the beginning of its text injected as context. This is a context-injection test, not a vector search or retrieval system.
- **Compare:** Run two models side by side against the same prompt and see which finishes with higher TPS.
- **History:** Review up to 50 completed benchmark results saved in the browser.
- **Model Info:** Inspect available Ollama model details and parameters.

Use the same prompt, token limit, backend configuration, and hardware when comparing runs. Compare sends both requests concurrently, so shared resources and server scheduling can affect the outcome.

## Install

1. Clone or download this repository, including `vendor` and `icons`.
2. Open `chrome://extensions` or `edge://extensions` in a Chromium-based browser.
3. Enable **Developer mode**, choose **Load unpacked**, and select this repository folder.
4. Start your model server and load a model before opening TPS Meter.

No package installation is needed to run the extension. PDF.js and its worker are bundled locally.

## Supported backends

| Backend | Default address | Availability |
| --- | --- | --- |
| Ollama | `http://localhost:11434` | Bench, RAG, Compare, Model Info |
| LM Studio | `http://localhost:1234` | Bench, RAG, Compare |
| llama.cpp `llama-server` | `http://localhost:8080` | Bench, RAG, Compare |
| Custom OpenAI-compatible endpoint | Enter the server base URL, without `/v1` | Bench only |

For llama.cpp, start `llama-server` with a GGUF model and select **llama.cpp**. Compare requires the server to expose the models you want to test; a server with one loaded model may offer only that model. The custom endpoint uses the extension's declared host permissions and does not add authentication headers. Cloud API key settings do not currently enable authenticated cloud benchmarking.

## How the measurements work

TPS is the backend-reported output-token count divided by the full request time, including prompt processing and network overhead. Time to first token (TTFT) is measured to the first non-empty text received, so it is an approximation of first-token latency. The response streams live; token counts and TPS appear after completion.

Ollama must return `eval_count`. OpenAI-compatible servers must support `stream_options.include_usage` and return `usage.completion_tokens`. Stream chunks are **not** counted as tokens. If token usage is unavailable, the extension displays that fact rather than estimating TPS or recording a result. Compare reports request errors and does not declare a winner when either result fails or lacks usage.

Prompts and any document excerpt are sent to the selected backend. History and saved cloud-key settings stay in browser storage; choose a trusted endpoint. PDF parsing uses bundled PDF.js and does not download executable code.

## What's new in 1.2.0

- Added llama.cpp server support in Bench, RAG, and Compare.
- Replaced inline event handlers and bundled PDF.js locally for Manifest V3 compatibility.
- Switched token metrics to backend-reported usage and made missing counts explicit.
- Fixed Compare error handling so failed runs do not produce a winner or history entry.
- Registered the existing extension icons for the toolbar action.

## License

TPS Meter is source-available under the [PolyForm Noncommercial License 1.0.0](LICENSE.md). It permits noncommercial uses such as personal experimentation, learning, testing, and academic research; commercial use requires separate permission. Consult the license for its full terms. The bundled PDF.js files have their own [Apache 2.0 license](vendor/PDFJS-LICENSE).

## Development

Run `npm test` with Node.js to execute the focused regression tests. The extension runs directly from the repository; the development dependency pins the source version of the bundled PDF.js files.
