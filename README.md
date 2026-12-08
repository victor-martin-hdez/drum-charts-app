# Drum Charts (web app)

Practise drum scores on an iPhone, iPad, Android phone or laptop: the score with a cursor that
follows the music, built-in drum sounds, loops by section or by bars, speed in bpm, count-in,
metronome, "% n" repeat counters, a gliding playhead, Go to bar, PDF export, and play-along with a
real recording. It works offline once installed. No account, no ads; your songs stay on your device.

**Open it:** https://victor-martin-hdez.github.io/drum-charts-app/

## Install it

**iPhone / iPad** (Safari)
1. Open the link above **in Safari** (not in Chrome or inside WhatsApp's browser).
2. Tap the **Share** button (square with an arrow) → **Add to Home Screen** (*Añadir a pantalla de
   inicio*) → **Add**.
3. Open **Drum Charts** from the home screen. From now on it works without internet.

**Android** (Chrome): open the link → menu ⋮ → **Install app** (or **Add to Home screen**).

**Laptop** (Chrome or Edge): open the link → the install icon in the address bar, or just bookmark it.

## Add your songs

The app plays **MusicXML** files (`.musicxml`), for example the ones made by the drumchart tools.
1. Put the files somewhere the device can see them: Files / iCloud Drive, Google Drive, a download, or
   save them from WhatsApp or email to **Files** first.
2. In the app, tap **Import…** and choose the song's `.zip` (made with **⋯ → Export** in Drum Charts:
   it holds the score and, if there is one, the recording), or one or more `.musicxml` files.
3. For **play-along** from loose files, import the song's `.mix.ogg` and `.audio.json` files too
   (same name as the `.musicxml`; older songs have `.band.ogg` and `.drums.ogg` instead).

Songs are kept inside the app on that device. The **⋯** button next to a song offers **Export (.zip)**,
to send it to someone, and **Delete**. Importing a song you already have asks before replacing it.

## Use it

Tap a song. **▶ Play** plays from the cursor; tap a bar (while stopped) to start there, or **Go to**
and type a bar number. The buttons at the top loop a section; **Loop bars** loops the bars you tap.
**Written / Full** switches between the chart as written (repeats, "% n" bars) and every bar written
out. **−/+** change the size; **PDF** saves the score as shown (on iPhone: Share → Print, then pinch out
on the preview to get a PDF to save or share). **Speed**, **Count-in**, **Tick** (metronome on ♩, ♪
or ♬), and **Box / Line / Red** (how the playing note is shown) are under the score.

On iPhone, if there is no sound, turn the volume up; with iOS older than 17, the side
silent switch also mutes the app.

## Edit a bar

Tap **Edit**, then the bar to change. A grid opens: 16 columns (beats 1 e & a, 2 e & a …) and one row
per instrument (crash, ride, open and closed hi-hat, toms, snare, kick, hi-hat foot), plus accent rows.
Tap squares to add or remove hits; the bar above shows the notation as you go. For an **accent**, tap the
column's square in the yellow **Accent >** row (the kick has its own **Kick accent >** row): accented hits
show a **>**. **▶ Hear** loops the bar
before, this bar and the bar after (with count-in and Tick if they are on) until **■ Stop**; changes are heard
on the next pass, and the column playing is outlined.
**Save** changes that bar everywhere it is played (also under "% n" repeats). **Original** puts a bar
back; **Undo all** removes every change to the song. Changes stay on the device, next to the song's
file. **Share changes** sends them as a small `.edits.json` file to whoever keeps the song's source.
Bars with triplets, 32nds, flams or ghost notes cannot be edited in the grid.

## Make a new song

Tap **+ New** in the song list: title, tempo and how many bars. The song opens in edit mode with empty
bars: tap a bar, fill the grid, **Save**. Under the grid, **Bar:** tools add a bar **before** or **after**,
**Copy ×N** repeats the bar N times after it (for grooves), **Section…** names a section starting at that
bar (it becomes a button to loop it), **Delete** removes the bar. **Song…** (in the yellow edit strip)
changes the title, composer and tempo, or deletes the song. New songs are marked ✎ in the list and stay
on the device. **Share song** sends it as a `song.json` for the drumchart tools (engraved PDF, audio).

## Language

The app speaks English, Spanish, Catalan, French, Italian and German: choose at the bottom of the song
list (**Language**). The first time, it uses the device's language when there is one for it.

## Updates

New versions arrive by themselves: open the app with internet now and then, and the next start uses
the new version. Your songs and settings are kept.

## Credits

Score drawing: [OpenSheetMusicDisplay](https://opensheetmusicdisplay.org/) (BSD-3-Clause, see
`OSMD-LICENSE.txt`). Drum sounds: rendered from the FluidR3_GM soundfont (MIT).
