SHELL := /bin/bash

UV ?= $(shell command -v uv 2>/dev/null)
PYTHON_SYS ?= $(shell command -v python3 || echo python3)
PLAYWRIGHT_DOWNLOAD_HOST ?=
VENV_DIR := backend/.venv
VENV_PY := $(abspath $(VENV_DIR)/bin/python)
VENV_PIP := $(abspath $(VENV_DIR)/bin/pip)
VENV_RUFF := $(abspath $(VENV_DIR)/bin/ruff)
VENV_PYTEST := $(abspath $(VENV_DIR)/bin/pytest)
VENV_UVICORN := $(abspath $(VENV_DIR)/bin/uvicorn)

.PHONY: setup fixtures dev test e2e e2e-baseline build run lint docker-config docker-build docker-up docker-down docker-logs

setup:
	@if [ -n "$(UV)" ]; then \
		cd backend && $(UV) venv --python "$(PYTHON_SYS)" .venv --allow-existing && $(UV) pip install --python .venv/bin/python -e ".[dev]"; \
	else \
		"$(PYTHON_SYS)" -m venv $(VENV_DIR) && $(VENV_PIP) install --upgrade pip && $(VENV_PIP) install -e "backend[dev]"; \
	fi
	cd frontend && npm ci
	cd frontend && $(if $(PLAYWRIGHT_DOWNLOAD_HOST),PLAYWRIGHT_DOWNLOAD_HOST="$(PLAYWRIGHT_DOWNLOAD_HOST)" )npx playwright install chromium

fixtures:
	$(VENV_PY) backend/tests/gen_fixtures.py

dev:
	@set -m; \
	$(VENV_UVICORN) app.main:app --app-dir backend --host 127.0.0.1 --port 8765 --reload $(if $(wildcard .env),--env-file .env) & \
	backend_pid=$$!; \
	(cd frontend && exec npm run dev -- --host 127.0.0.1 --port 5173) & \
	frontend_pid=$$!; \
	cleanup() { \
		trap - INT TERM EXIT; \
		kill -TERM -"$$backend_pid" 2>/dev/null || kill -TERM "$$backend_pid" 2>/dev/null || true; \
		kill -TERM -"$$frontend_pid" 2>/dev/null || kill -TERM "$$frontend_pid" 2>/dev/null || true; \
		wait "$$backend_pid" "$$frontend_pid" 2>/dev/null || true; \
	}; \
	trap cleanup INT TERM EXIT; \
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
	PB_TEST_HOOKS="" PB_FIXED_NOW="" PB_SERVE_STATIC=1 $(VENV_UVICORN) app.main:app --app-dir backend --host 127.0.0.1 --port 8765 --workers 1 $(if $(wildcard .env),--env-file .env)

lint:
	cd backend && $(VENV_RUFF) check app tests
	cd frontend && npx tsc --noEmit

docker-config:
	docker compose config -q

docker-build:
	docker compose build

docker-up:
	docker compose up -d --build

docker-down:
	docker compose down

docker-logs:
	docker compose logs -f
