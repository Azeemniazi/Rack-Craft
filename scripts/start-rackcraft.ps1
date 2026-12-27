param(
    [switch]$LocalModel,
    [ValidateRange(1024, 65535)]
    [int]$Port = 8768,
    [ValidateRange(1024, 65535)]
    [int]$ModelPort = 11534,
    [string]$Model = 'qwen2.5:7b-instruct'
)

$ErrorActionPreference = 'Stop'
$rackCraftRoot = Split-Path -Parent $PSScriptRoot
$ollamaProcess = $null

if (-not (Test-Path -LiteralPath (Join-Path $rackCraftRoot 'frontend\dist\index.html'))) {
    throw 'Build the frontend before starting RackCraft. See README.md for setup.'
}

Push-Location -LiteralPath $rackCraftRoot
try {
    if ($LocalModel) {
        $env:OLLAMA_MODELS = Join-Path $rackCraftRoot 'runtime\ollama-models'
        $env:OLLAMA_HOST = "127.0.0.1:$ModelPort"
        $env:OLLAMA_CONTEXT_LENGTH = '8192'
        $env:OLLAMA_NUM_PARALLEL = '1'
        $env:OLLAMA_NO_CLOUD = '1'
        $env:OLLAMA_KEEP_ALIVE = '15m'
        New-Item -ItemType Directory -Path $env:OLLAMA_MODELS -Force | Out-Null
        $tagsUrl = "http://127.0.0.1:$ModelPort/api/tags"
        $tags = $null
        try { $tags = Invoke-RestMethod -Uri $tagsUrl -TimeoutSec 2 } catch {}
        if ($null -eq $tags) {
            $server = @{
                FilePath = (Get-Command ollama.exe).Source
                ArgumentList = 'serve'
                WindowStyle = 'Hidden'
                PassThru = $true
            }
            $ollamaProcess = Start-Process @server
            for ($attempt = 0; $attempt -lt 20 -and $null -eq $tags; $attempt++) {
                if ($ollamaProcess.HasExited) { throw 'The local Ollama service could not start.' }
                try { $tags = Invoke-RestMethod -Uri $tagsUrl -TimeoutSec 2 } catch { Start-Sleep -Milliseconds 500 }
            }
        }
        if ($null -eq $tags -or $Model -notin @($tags.models | ForEach-Object name)) {
            throw "The local Ollama service does not have $Model. Follow the local-model setup in README.md."
        }
        $env:LLM_PROVIDER = 'ollama'
        $env:LLM_BASE_URL = "http://127.0.0.1:$ModelPort/v1"
        $env:LLM_MODEL = $Model
    }
    python -m uvicorn backend.main:app --host 127.0.0.1 --port $Port
    if ($LASTEXITCODE) { throw "RackCraft server exited with code $LASTEXITCODE." }
} finally {
    if ($ollamaProcess -and -not $ollamaProcess.HasExited) { Stop-Process -InputObject $ollamaProcess }
    Pop-Location
}
