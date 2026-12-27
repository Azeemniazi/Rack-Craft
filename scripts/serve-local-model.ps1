param(
    [ValidateRange(1024, 65535)]
    [int]$Port = 11534
)

$ErrorActionPreference = 'Stop'
$rackCraftRoot = Split-Path -Parent $PSScriptRoot
$modelStore = Join-Path $rackCraftRoot 'runtime\ollama-models'
New-Item -ItemType Directory -Force -Path $modelStore | Out-Null

$env:OLLAMA_MODELS = $modelStore
$env:OLLAMA_HOST = "127.0.0.1:$Port"
$env:OLLAMA_CONTEXT_LENGTH = '8192'
$env:OLLAMA_NUM_PARALLEL = '1'
$env:OLLAMA_NO_CLOUD = '1'
ollama serve
