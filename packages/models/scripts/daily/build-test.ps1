# The daily workflow's build and tests (run from the repo root): the catalog and every
# package it is built on, in dependency order, then the tests of the packages that read
# it (and the Ollama catalog, @aeye/ollama). Run before the push, and again when main moved under the refresh and it was rebased.
foreach ($p in 'schema', 'core', 'ai', 'openai', 'openrouter', 'anthropic', 'replicate', 'aws', 'google', 'models', 'ollama') {
  npm run build -w "@aeye/$p"
  if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
}
foreach ($p in 'models', 'ai', 'openai', 'anthropic', 'google', 'openrouter', 'aws', 'ollama') {
  Write-Output "=== @aeye/$p"
  npm run test -w "@aeye/$p"
  if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
}
