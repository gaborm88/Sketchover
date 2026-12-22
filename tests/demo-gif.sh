#!/bin/sh
# Makes assets/demo.gif from the videos of the last C35 run, with a caption under each part.
set -e
repo=$(cd "$(dirname "$0")/.." && pwd)
cd "$repo"/test-results/output/demo-*/
font=$(fc-match -f '%{file}' 'sans:bold')
# A part with its caption in a band below it, so that nothing is covered.
part() {
  printf "[%s:v]fps=10,scale=960:540,pad=960:596:0:0:0x17181c,drawtext=fontfile='%s':text='%s':fontcolor=white:fontsize=24:x=(w-tw)/2:y=556[v%s];" "$1" "$font" "$2" "$1"
}
ffmpeg -v error -y -i record.webm -i save.webm -i plan.webm -i result.webm -filter_complex "\
$(part 0 '1 · Record. Press Record, then use the site as usual')\
$(part 1 '2 · Press Stop, name the flow, then Save and plan')\
$(part 2 '3 · The plan opens in a new tab. Tell your agent what to change')\
$(part 3 '4 · The agent changes a copy of your pages')\
[v0][v1][v2][v3]concat=n=4,split[a][b];[a]palettegen[p];[b][p]paletteuse=dither=bayer" "$repo"/assets/demo.gif
