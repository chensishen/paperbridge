SHELL := /bin/zsh

PYTHON_PATH := $(shell for p in python3.13 python3.12 python3.11; do \
	command -v $$p 2>/dev/null && break; \
done)
ifeq ($(strip $(PYTHON_PATH)),)
PYTHON_PATH := $(shell command -v python3 2>/dev/null || true)
endif
ifeq ($(strip $(PYTHON_PATH)),)
PYTHON_PATH := /Users/admin/.cache/codex-runtimes/codex-primary-runtime/dependencies/python/bin/python3
endif

BUNDLED_NODE := /Users/admin/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/bin/node
NODE_PATH := $(shell if [ -x "$(BUNDLED_NODE)" ]; then echo "$(BUNDLED_NODE)"; \
	else command -v node 2>/dev/null || true; fi)
PNPM_PATH := $(shell command -v pnpm 2>/dev/null || true)
ifeq ($(strip $(PNPM_PATH)),)
PNPM_PATH := /Users/admin/.cache/codex-runtimes/codex-primary-runtime/dependencies/bin/fallback/pnpm
endif
TOOL_PATH := $(dir $(NODE_PATH)):$(dir $(PNPM_PATH)):$$PATH

PYTHON ?= $(PYTHON_PATH)
PNPM ?= $(PNPM_PATH)
VENV := .venv
VENV_PY := $(VENV)/bin/python
VENV_UVICORN := $(VENV)/bin/uvicorn
VENV_PYTEST := $(VENV)/bin/pytest
VENV_RUFF := $(VENV)/bin/ruff

.PHONY: setup fixtures dev test e2e e2e-baseline build run lint clean

setup:
	$(PYTHON) -m venv $(VENV)
	$(VENV_PY) -m pip install --upgrade pip
	$(VENV_PY) -m pip install -e "backend[dev]"
	cd frontend && PATH=$(TOOL_PATH) $(PNPM) install
	@if [ "$$(uname)" = "Darwin" ] && [ -x "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" ]; then \
		echo "Using installed Google Chrome for Playwright."; \
	else \
		cd frontend && PATH=$(TOOL_PATH) $(PNPM) exec playwright install chromium; \
	fi

fixtures:
	$(VENV_PY) backend/tests/gen_fixtures.py

dev:
	@trap 'kill 0' INT TERM EXIT; \
	PB_DATA_DIR=$${PB_DATA_DIR:-./data} $(VENV_UVICORN) backend.app.main:app \
		--host 127.0.0.1 --port 8765 & \
	cd frontend && PATH=$(TOOL_PATH) $(PNPM) dev & \
	wait

test:
	$(VENV_PYTEST) -q backend/tests
	cd frontend && PATH=$(TOOL_PATH) $(PNPM) test
	$(VENV_PY) usability/test_analyze.py

e2e: build
	cd frontend && PATH=$(TOOL_PATH) $(PNPM) exec playwright test

e2e-baseline: build
	cd frontend && PATH=$(TOOL_PATH) $(PNPM) exec playwright test --update-snapshots

build:
	cd frontend && PATH=$(TOOL_PATH) $(PNPM) build

run: build
	$(VENV_UVICORN) backend.app.main:app --host 127.0.0.1 --port 8765

lint:
	$(VENV_RUFF) check backend usability
	cd frontend && PATH=$(TOOL_PATH) $(PNPM) lint

clean:
	@echo "Clean generated caches with the commands documented in README.md."
