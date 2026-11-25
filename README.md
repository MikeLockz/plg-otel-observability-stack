# PLG + OTel Observability Stack

A comprehensive, containerized observability stack combining **Prometheus**, **Grafana Mimir**, **Loki**, **Grafana**, **Tempo**, and the **OpenTelemetry Collector**. This stack provides a unified platform for metrics, logs, and traces, enabling full-stack observability for your applications and infrastructure with long-term storage capabilities.

## 🚀 Features

*   **Unified Visualization**: Grafana dashboards for metrics, logs, and traces.
*   **Centralized Logging**: Loki for efficient log aggregation and querying.
*   **Metrics Collection**: Prometheus for scraping and **Grafana Mimir** for long-term, scalable metrics storage.
*   **Distributed Tracing**: Tempo for high-volume trace storage and analysis.
*   **OpenTelemetry Support**: OTel Collector configured to ingest OTLP data (gRPC/HTTP).
*   **Infrastructure Monitoring**: Built-in collection of Host metrics (CPU, Memory, Disk) and Docker container stats.

## 🏗 Architecture

The stack runs entirely on Docker Compose. The **OpenTelemetry Collector** acts as the central agent, receiving telemetry from:
1.  **Applications** (via OTLP).
2.  **Host System** (via Host Metrics receiver).
3.  **Docker Engine** (via Docker Stats & Filelog receivers).

Data is then processed and routed to the respective backends:
*   **Metrics** → Prometheus → Mimir (Long-term Storage)
*   **Logs** → Loki
*   **Traces** → Tempo

For a detailed breakdown, see [Architecture Documentation](docs/architecture.md).

## 📋 Prerequisites

*   [Docker](https://docs.docker.com/get-docker/)
*   [Docker Compose](https://docs.docker.com/compose/install/)

## ⚡️ Quick Start

1.  **Clone the repository:**
    ```bash
    git clone <repository-url>
    cd plg-otel-observability-stack
    ```

2.  **Start the stack:**
    ```bash
    docker-compose up -d
    ```

3.  **Verify services are running:**
    ```bash
    docker-compose ps
    ```

## 🔌 Services & Ports

| Service | Port | Description |
| :--- | :--- | :--- |
| **Grafana** | `3000` | Visualization UI (User: `admin`, Pass: `admin`) |
| **Prometheus** | `9090` | Metrics Server |
| **Loki** | `3100` | Logs Aggregation System |
| **Tempo** | `3200` | Distributed Tracing Backend |
| **OTel Collector** | `4317` | OTLP gRPC Receiver |
| **OTel Collector** | `4318` | OTLP HTTP Receiver |
| **OTel Collector** | `8889` | Prometheus Exporter (Internal) |
| **Mimir** | `9009` | Long-term Metrics Storage |
| **Minio** | `9000` | S3-compatible Object Storage (UI) |

## ⚙️ Configuration

Configuration files are located in the `config/` directory:

*   `config/otel-collector.yml`: Configures receivers (Host, Docker, OTLP), processors, and exporters.
*   `config/prometheus.yml`: Prometheus scrape configs.
*   `config/loki-config.yml`: Loki storage and retention settings.
*   `config/tempo-config.yml`: Tempo configuration.
*   `config/mimir.yml`: Mimir monolithic configuration.
*   `config/mimir-alertmanager.yml`: Mimir Alertmanager configuration.
*   `config/grafana/`: Grafana provisioning for datasources and dashboards.

## 📊 Usage

### Accessing Dashboards
1.  Open your browser and navigate to `http://localhost:3000`.
2.  Login with default credentials:
    *   **Username:** `admin`
    *   **Password:** `admin`
3.  Explore the pre-provisioned dashboards or create your own.

### Sending Telemetry
Configure your applications to send OTLP data to the collector:
*   **gRPC Endpoint:** `localhost:4317`
*   **HTTP Endpoint:** `localhost:4318`

### Host & Docker Monitoring
The stack automatically starts monitoring the host machine and running Docker containers. You can query these metrics in Prometheus (e.g., `host_cpu_usage`, `docker_container_memory_usage`) or view them in Grafana.

## 📚 Documentation

*   [Architecture Overview](docs/architecture.md)
*   [Deployment Guide](docs/deployment_guide.md)

## Docker diagnostic log rotation

Every service in `docker-compose.yml` uses the shared `x-logging` policy:
Docker `json-file`, `max-size: "20m"`, `max-file: "5"`. This bounds stdout/stderr
storage to approximately 100 MB per container (900 MB across the nine services),
with oldest files discarded on rotation. Retention is size-based, not time-based.
JSON format is retained for the OTel filelog collector. Loki stays at `info`.
This policy does not change retention of application logs stored inside Loki.

Logging settings apply when containers are created. To apply a policy change,
validate with `docker compose config -q`, then recreate affected services using
`docker compose up -d --no-deps --force-recreate --pull never --no-build SERVICE`.
Verify image tags still refer to the deployed image IDs first; do not combine
rotation maintenance with an image upgrade. Recreate one service at a time,
collectors last, retaining all volumes. Collection is briefly interrupted during
recreation; it is not a lossless migration. Do not use `down -v` or manipulate
Docker's active log files directly.

### Verified rollout — 2026-11-24 (America/Denver)

All nine services on LXC 900 were recreated with these limits, using the same
image IDs, environment, port bindings and volume/bind mounts. The old unlimited
Loki diagnostic file (about 19.4 GB) was removed by Docker during recreation.
Root filesystem use fell from 90% to 54%, with approximately 27 GiB free.
All nine service endpoints/readiness checks passed after recreation, including
Loki queries and OTel metrics. Prometheus retained its two working local scrape
targets; the three existing stopped-LXC-902 targets remain down.
A compressed recent sample (at most 1 MiB before compression), previous Compose
file and private container metadata are retained root-only in
`/root/maintenance/log-rotation-20261125T035224Z/` on LXC 900. The UTC directory
timestamp falls on November 25; the rollout occurred November 24 in Denver.
These are maintenance recovery artifacts, not a continuing full-log archive.

For configuration rollback, restore the saved Compose file in the runner's
working directory and recreate only the affected services with the same images
and retained volumes. This reverts the log limits; removed diagnostic history
cannot be restored beyond the saved sample. Prefer keeping the bounded policy.

Log-source coverage checked during rollout: Loki receives local monitoring-stack
container logs through OTel, plus NUC10 Docker errors and host journal errors
through Alloy (`job="nuc10-failures"`). Recent Loki records confirm both Docker
and journal feeds. No VPS or Home Assistant streams appeared in the last-day
source inventory. No forwarding add-on or matching forwarding configuration was
found in the Home Assistant files checked; VPS live SSH verification timed out.
See `lockdev-home/docs/FAILURE_MONITORING.md` for the NUC10 filters and limits.
