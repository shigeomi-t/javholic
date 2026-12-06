# 品質の判定 (CLIP) の Python の実行環境を %LOCALAPPDATA%\javholic\clip-venv に作る。uv が要る。
# 保存先の HDD (G:) には作らない (細かいファイルが多く、SMR の HDD が止まるため)。
$ErrorActionPreference = 'Stop'
$venv = Join-Path $env:LOCALAPPDATA 'javholic\clip-venv'
uv venv $venv --python 3.11
$py = Join-Path $venv 'Scripts\python.exe'
uv pip install --python $py torch torchvision --index-url https://download.pytorch.org/whl/cu124
uv pip install --python $py open_clip_torch numpy pillow
& $py -c "import torch, open_clip; print('torch', torch.__version__, 'cuda', torch.cuda.is_available())"
Write-Host "準備ができました: $py"
