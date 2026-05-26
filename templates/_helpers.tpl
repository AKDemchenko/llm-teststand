{{/*
Expand the name of the chart.
*/}}
{{- define "llm-teststand.name" -}}
{{- default .Chart.Name .Values.nameOverride | trunc 63 | trimSuffix "-" }}
{{- end }}

{{/*
Common labels
*/}}
{{- define "llm-teststand.labels" -}}
helm.sh/chart: {{ .Chart.Name }}-{{ .Chart.Version }}
app.kubernetes.io/managed-by: {{ .Release.Service }}
app.kubernetes.io/instance: {{ .Release.Name }}
{{- end }}

{{/*
Namespace shortcut
*/}}
{{- define "llm-teststand.namespace" -}}
{{ .Values.namespace | default "llm-teststand" }}
{{- end }}
