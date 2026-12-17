# The daily workflow's build and tests (run from the repo root): the catalog and every
# package it is built on, in dependency order, then the unit tests of the packages that read
# it (and the Ollama catalog, @aeye/ollama). Run by models:verify before the push, and again when
# main moved under the refresh and it was rebased.
#
# Never the live provider tests: they spend credits, and a provider's outage or an empty
# balance says nothing about the data (it kept every model from going out on 2026-12-16 and 17).
# So the unit suites run, and without the keys this machine has.
Get-ChildItem Env: | Where-Object { $_.Name -match '_API_KEY$|^AWS_' } | ForEach-Object { Remove-Item "Env:$($_.Name)" }

foreach ($p in 'schema', 'core', 'ai', 'openai', 'openrouter', 'anthropic', 'replicate', 'aws', 'google', 'models', 'ollama') {
  npm run build -w "@aeye/$p"
  if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
}
foreach ($p in 'models', 'ai', 'openai', 'anthropic', 'google', 'openrouter', 'aws', 'ollama') {
  Write-Output "=== @aeye/$p"
  $suite = if ((Get-Content "packages/$p/package.json" -Raw | ConvertFrom-Json).scripts.'test:unit') { 'test:unit' } else { 'test' }
  npm run $suite -w "@aeye/$p"
  if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
}
exit 0
