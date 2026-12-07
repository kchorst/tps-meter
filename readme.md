# TPS Meter — LLM Throughput Benchmark

TPS Meter is a lightweight browser extension designed to benchmark the token-per-second (TPS) throughput of models served by Ollama, LM Studio, or a supported custom endpoint. Whether you are running models via Ollama, LM Studio, or custom API endpoints, this tool provides real-time performance metrics to help you optimize your setup.

## License: Non-Commercial Use Only

This repository contains source-available code and utilities strictly governed by the **PolyForm Noncommercial License 1.0.0**.

* **Allowed:** Free for personal experimentation, individual learning, testing, and academic research.
* **Prohibited:** Commercial use, corporate deployment, resale, or monetization of this software in a business environment is strictly forbidden.

For the full binding legal text, please see the accompanying [LICENSE.md](LICENSE.md) file.

## Features
* **Benchmark Mode:** Measure tokens-per-second (TPS), Time to First Token (TTFT), and total execution time.
* **RAG Bench:** Test model performance while injecting document context (PDF/TXT support).
* **Compare Mode:** Run a side-by-side "race" between two models to see which one performs faster.
* **Model Info:** Inspect Ollama model configurations, including context length, temperature, and system prompts.
* **History:** Track and review your previous benchmark results.

## Setup
1. Clone this repository to your local machine.
2. Open your browser's extension management page (e.g., `chrome://extensions` in Chrome or `edge://extensions` in Edge).
3. Enable **Developer mode** in the top-right corner.
4. Click **Load unpacked** and select the folder containing these files.

## Supported Backends
* **Ollama:** Connects to `http://localhost:11434`
* **LM Studio:** Connects to `http://localhost:1234`
* **Custom:** Ability to point to any compatible API endpoint.

## Usage
Simply open the extension popup, select your backend and model, input your prompt, and hit **Run**. The extension will stream the output and calculate your metrics in real-time.

---
*Built for local LLM enthusiasts.*
