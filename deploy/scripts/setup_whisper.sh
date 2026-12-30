#!/usr/bin/env bash
# One-time install of whisper.cpp and the "small" speech model on the server, for call audit.
#   sudo bash /opt/jaadu-diet-crm/deploy/scripts/setup_whisper.sh
# Downloads from the official whisper.cpp project (github.com/ggml-org/whisper.cpp) and its model script (about 470 MB).
set -euo pipefail
DIR=/opt/whisper.cpp
apt-get update -q && apt-get install -y -q git cmake g++ make curl
[[ -d $DIR ]] || git clone --depth 1 https://github.com/ggml-org/whisper.cpp "$DIR"
cmake -S "$DIR" -B "$DIR/build" -DCMAKE_BUILD_TYPE=Release
nice -n 19 cmake --build "$DIR/build" -j 2 --target whisper-cli
bash "$DIR/models/download-ggml-model.sh" small
ln -sf "$DIR/build/bin/whisper-cli" "$DIR/main"
"$DIR/main" -h >/dev/null 2>&1 && echo "whisper is ready at $DIR/main"
