#!/bin/zsh
# Capture every scene of the film and assemble each into public/clips/<name>.mp4,
# with its log beside it, then bake the two time-lapses from b-timelapse.
# Run from demo/video with the harness up (OATS_HARNESS, default port 5391).
#   zsh director/capture-all.sh                 every scene
#   zsh director/capture-all.sh d-check e-stop  only these
set -e
export PATH=/opt/homebrew/opt/node@24/bin:$PATH
outdir=out/capture
# zsh does not split a default word list, so the scenes are an array.
if (( $# )); then
  scenes=("$@")
else
  scenes=(a-record b-timelapse d-check e-stop f-reading f-connections g-search h-global)
fi
for scene in $scenes; do
  echo "== $scene $(date +%H:%M:%S)"
  node director/capture.mjs director/scenes/$scene.mjs $outdir/$scene
  node director/assemble.mjs $outdir/$scene public/clips/$scene.mp4
  cp $outdir/$scene/capture.json public/clips/$scene.json
  if [[ $scene == b-timelapse ]]; then node director/bake-lapse.mjs; fi
done
echo "done $(date +%H:%M:%S)"
