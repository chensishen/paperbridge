SHELL := /bin/bash

UV := $(shell command -v uv 2>/dev/null)
PYTHON_SYS := $(shell if [ -x /opt/anaconda3/bin/python3.13 ]; then echo /opt/anaconda3/bin/python3.13; else command -v python3; fi)
VENV_DIR := backend/.venv
VENV_PY := $(abspath $(VENV_DIR)/bin/python)
VENV_PIP := $(abspath $(VENV_DIR)/bin/pip)
VENV_RUFF := $(abspath $(VENV_DIR)/bin/ruff)
VENV_PYTEST := $(abspath $(VENV_DIR)/bin/pytest)
VENV_UVICORN := $(abspath $(VENV_DIR)/bin/uvicorn)

.PHONY: setup fixtures dev test e2e e2e-baseline build run lint

setup:
	@if [ -n "$(UV)" ]; then \
		cd backend && $(UV) venv --python $(PYTHON_SYS) .venv --allow-existing && $(UV) pip install --python .venv/bin/python -e ".[dev]"; \
	else \
		$(PYTHON_SYS) -m venv $(VENV_DIR) && $(VENV_PIP) install --upgrade pip && $(VENV_PIP) install -e "backend[dev]"; \
	fi
	cd frontend && npm install
	cd frontend && PLAYWRIGHT_DOWNLOAD_HOST=https://npmmirror.com/mirrors/playwright npx playwright install chromium

fixtures:
	$(VENV_PY) backend/tests/gen_fixtures.py

dev:
	@trap 'kill 0' INT TERM EXIT; \
	(PB_DATA_DIR=$(abspath ./data) $(VENV_UVICORN) app.main:app --app-dir backend --host 127.0.0.1 --port 8765 --reload) & \
	(cd frontend && npm run dev -- --host 127.0.0.1 --port 5173) & \
	wait

test:
	cd backend && $(VENV_PYTEST) -q
	cd frontend && npm run test -- --run
	$(VENV_PY) -m pytest usability/test_analyze.py -q

e2e:
	cd frontend && VITE_TEST_HOOKS=1 npm run build
	cd frontend && npx playwright test

e2e-baseline:
	cd frontend && VITE_TEST_HOOKS=1 npm run build
	cd frontend && npx playwright test --update-snapshots

build:
	cd frontend && npm run build

run: build
	env -u PB_TEST_HOOKS -u PB_FIXED_NOW PB_SERVE_STATIC=1 PB_DATA_DIR=$(abspath ./data) $(VENV_UVICORN) app.main:app --app-dir backend --host 127.0.0.1 --port 8765

lint:
	cd backend && $(VENV_RUFF) check app tests
	cd frontend && npx tsc --noEmit
