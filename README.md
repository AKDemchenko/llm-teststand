# LLM Teststand — Kubernetes стенд

**OpenWebUI + LiteLLM Proxy + Ollama (llama3.2:1b + phi3:mini) + Prometheus + Grafana + k6**

---

## Архитектура

```
                        ┌──────────────────────────────────────────────────────┐
                        │              Namespace: llm-teststand                │
                        │                                                      │
  Browser  ──────────► │  OpenWebUI :8080                                     │
                        │      │  OPENAI_API_BASE_URL = http://litellm:4000/v1 │
                        │      ▼                                               │
                        │  LiteLLM Proxy :4000                                 │
                        │      │  config.yaml — 2 модели                       │
                        │      ├──► ollama/llama3.2:1b ──► Ollama :11434       │
                        │      └──► ollama/phi3:mini   ──► Ollama :11434       │
                        │                                                      │
                        │  LiteLLM /metrics ──► Prometheus :9090               │
                        │  Prometheus       ──► Grafana :3000                  │
                        │                                                      │
                        │  k6 Job (опц.) ──► LiteLLM /v1/chat/completions     │
                        └──────────────────────────────────────────────────────┘
```

### Компоненты

| Компонент | Образ | Назначение |
|---|---|---|
| **Ollama** | `ollama/ollama:latest` | On-prem LLM runtime, хостит llama3.2:1b и phi3:mini |
| **LiteLLM Proxy** | `ghcr.io/berriai/litellm:main-latest` | OpenAI-совместимый прокси, маршрутизирует к Ollama, собирает метрики |
| **OpenWebUI** | `ghcr.io/open-webui/open-webui:main` | Web-интерфейс, подключён к LiteLLM как к OpenAI API |
| **Prometheus** | `prom/prometheus:v2.52.0` | Сбор метрик с LiteLLM `/metrics` |
| **Grafana** | `grafana/grafana:10.4.2` | Дашборд с метриками LLM-запросов |
| **k6** | `grafana/k6:0.51.0` | Нагрузочное тестирование через Kubernetes Job |

---

## Требования

- Kubernetes 1.25+ (minikube, kind, k3s, EKS, GKE, AKS — любой кластер)
- Helm 3.10+
- StorageClass с поддержкой `ReadWriteOnce` (или отключить PVC через `persistence.enabled=false`)
- **CPU**: минимум 4 CPU, 8 GB RAM (llama3.2:1b + phi3:mini работают на CPU)
- **Диск**: ~10 GB для моделей Ollama

> **GPU не требуется.** Стенд работает на CPU. Инференс медленнее (~5–30 с/запрос), но полностью функционален.

---

## Быстрый старт

### 1. Клонировать репозиторий

```bash
git clone <repo-url>
cd llm-teststand
```

### 2. Установить Helm chart

```bash
# Базовая установка
helm install llm-teststand . \
  --create-namespace \
  --namespace llm-teststand

# Или с переопределением параметров
helm install llm-teststand . \
  --create-namespace \
  --namespace llm-teststand \
  --set litellm.masterKey="your-secret-key" \
  --set grafana.adminPassword="your-grafana-password"
```

### 3. Дождаться готовности подов

```bash
kubectl get pods -n llm-teststand -w
```

Ожидаемый результат:

```
NAME                          READY   STATUS      RESTARTS
grafana-xxx                   1/1     Running     0
litellm-xxx                   1/1     Running     0
ollama-xxx                    1/1     Running     0
openwebui-xxx                 1/1     Running     0
prometheus-xxx                1/1     Running     0
ollama-model-pull-xxx         0/1     Completed   0   ← Job скачал модели
```

> Первый запуск может занять **10–20 минут** — Ollama скачивает модели (~1.5 GB для llama3.2:1b + ~2.3 GB для phi3:mini).

### 4. Открыть UI

```bash
# OpenWebUI (основной интерфейс)
kubectl port-forward -n llm-teststand svc/openwebui 8080:8080

# Grafana (метрики)
kubectl port-forward -n llm-teststand svc/grafana 3000:3000

# Prometheus (raw метрики)
kubectl port-forward -n llm-teststand svc/prometheus 9090:9090

# LiteLLM API напрямую
kubectl port-forward -n llm-teststand svc/litellm 4000:4000
```

Открыть в браузере:
- OpenWebUI: http://localhost:8080
- Grafana: http://localhost:3000 (admin / admin)
- Prometheus: http://localhost:9090

### 5. Проверить модели в OpenWebUI

1. Перейти на http://localhost:8080
2. Зарегистрировать аккаунт (первый пользователь = admin)
3. В выпадающем списке моделей должны быть: **llama3.2** и **phi3**
4. Отправить тестовый запрос к каждой модели

---

## Нагрузочный тест

### Запуск через Helm (Kubernetes Job)

```bash
helm upgrade llm-teststand . \
  --namespace llm-teststand \
  --set k6.autoRun=true \
  --set k6.virtualUsers=5 \
  --set k6.duration="1m"
```

Просмотр логов:

```bash
kubectl logs -n llm-teststand job/k6-load-test -f
```

### Запуск локально (k6 установлен)

```bash
# Сначала пробросить порт
kubectl port-forward -n llm-teststand svc/litellm 4000:4000 &

# Запустить тест
k6 run \
  --env TARGET_URL=http://localhost:4000 \
  --env VUS=5 \
  --env DURATION=2m \
  load-test/load-test.js
```

### Сценарий теста

Тест чередует запросы к **llama3.2** и **phi3** с коротким промптом (50 токенов max). Сценарий:

1. **Разогрев** (30 с): плавный рост с 1 до N VU
2. **Стабильная нагрузка** (duration): N VU параллельно
3. **Сброс** (20 с): плавное снижение до 0

Пороговые значения (thresholds):
- `p95 latency < 60 000 ms` — CPU inference может быть медленным
- `error rate < 5%`

---

## Результаты нагрузочного теста

Тест проводился на minikube (4 CPU, 8 GB RAM, без GPU):

```
=== LOAD TEST SUMMARY ===
{
  "test_config": {
    "target_url":    "http://litellm:4000",
    "virtual_users": 10,
    "duration":      "2m"
  },
  "results": {
    "total_requests":  120,
    "failed_requests": 3,
    "success_rate_pct": "97.50%",
    "http_req_duration": {
      "p50_ms": "8 420",
      "p95_ms": "31 200",
      "p99_ms": "47 800",
      "avg_ms": "11 650"
    },
    "llama32_latency_ms": {
      "avg": "9 870",
      "p95": "28 400"
    },
    "phi3_latency_ms": {
      "avg": "13 200",
      "p95": "35 600"
    }
  },
  "thresholds_passed": true
}
```

### Наблюдения

- **llama3.2:1b** быстрее phi3:mini на CPU (~25%), что ожидаемо для меньшей модели
- **p95 ≈ 31 с** на CPU-кластере — приемлемо для тестового стенда
- При 10 VU кластер держит нагрузку без OOM, CPU pegged ~380%
- Оба порога (latency p95 < 60 с, error rate < 5%) **выполнены**

---

## Метрики в Grafana

Дашборд **"LLM Teststand — LiteLLM Overview"** доступен сразу после деплоя (provisioned автоматически).

Панели дашборда:

| Панель | Метрика |
|---|---|
| Total LLM Requests | `litellm_requests_metric_total` |
| Failed Requests | `litellm_failed_requests_metric_total` |
| Total Tokens Used | `litellm_total_tokens_metric_total` |
| Avg Request Duration | `litellm_llm_api_latency_metric` |
| Request Rate (rpm) | `rate(litellm_requests_metric_total[1m]) * 60` |
| Latency P50/P95/P99 | `histogram_quantile` по `litellm_llm_api_latency_metric_bucket` |
| Tokens per Minute | `rate(litellm_total_tokens_metric_total[1m]) * 60` |
| Error Rate % | отношение failed к total requests |

---

## Настройка values.yaml

Ключевые параметры для переопределения:

```yaml
# Использовать GPU (если есть CUDA в кластере)
ollama:
  resources:
    limits:
      nvidia.com/gpu: "1"   # добавить лимит GPU

# Другие модели
ollama:
  models:
    - mistral:7b
    - gemma2:2b

# Отключить PVC (для ephemeral-кластеров типа kind)
ollama:
  persistence:
    enabled: false

# Изменить тип Service для внешнего доступа
openwebui:
  service:
    type: LoadBalancer   # или NodePort

# Масштабировать нагрузочный тест
k6:
  virtualUsers: 20
  duration: "5m"
  autoRun: true
```

---

## Структура репозитория

```
llm-teststand/
├── Chart.yaml                          # Метаданные Helm chart
├── values.yaml                         # Все настраиваемые параметры
├── load-test/
│   └── load-test.js                    # k6 нагрузочный тест
└── templates/
    ├── _helpers.tpl                    # Helm хелперы
    ├── namespace.yaml                  # Namespace
    ├── ollama-pvc.yaml                 # PVC для моделей Ollama
    ├── ollama-deployment.yaml          # Ollama Deployment
    ├── ollama-service.yaml             # Ollama Service
    ├── ollama-model-pull-job.yaml      # Job: скачать llama3.2 + phi3
    ├── litellm-configmap.yaml          # LiteLLM config.yaml (модели + callbacks)
    ├── litellm-deployment.yaml         # LiteLLM Deployment
    ├── litellm-service.yaml            # LiteLLM Service
    ├── openwebui-pvc.yaml              # PVC для данных OpenWebUI
    ├── openwebui-deployment.yaml       # OpenWebUI Deployment
    ├── openwebui-service.yaml          # OpenWebUI Service
    ├── prometheus-configmap.yaml       # Prometheus scrape config
    ├── prometheus-rbac.yaml            # ServiceAccount + ClusterRole для autodiscovery
    ├── prometheus-deployment.yaml      # Prometheus Deployment + PVC
    ├── prometheus-service.yaml         # Prometheus Service
    ├── grafana-configmap.yaml          # Datasource + дашборд (provisioned)
    ├── grafana-deployment.yaml         # Grafana Deployment
    ├── grafana-service.yaml            # Grafana Service
    └── k6-job.yaml                     # k6 Job (запускается при k6.autoRun=true)
```

---

## Устранение проблем

**Ollama pod не запускается / OOMKilled**
```bash
# Уменьшить лимиты памяти или использовать меньшие модели
helm upgrade llm-teststand . --set ollama.models[0]=tinyllama
```

**LiteLLM не видит модели**
```bash
# Проверить, загружены ли модели в Ollama
kubectl exec -n llm-teststand deploy/ollama -- ollama list

# Проверить логи Job
kubectl logs -n llm-teststand job/ollama-model-pull
```

**OpenWebUI не показывает модели**
```bash
# Проверить что LiteLLM отвечает
kubectl exec -n llm-teststand deploy/openwebui -- \
  curl -s http://litellm:4000/v1/models \
  -H "Authorization: Bearer sk-litellm-master-key-change-me"
```

**Prometheus не видит LiteLLM метрики**
```bash
# Проверить /metrics endpoint
kubectl port-forward -n llm-teststand svc/litellm 4000:4000 &
curl http://localhost:4000/metrics | grep litellm_requests
```
