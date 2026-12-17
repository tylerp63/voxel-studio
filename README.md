# Voxel Studio

Change the sounds, captions, voice lines, shots and cuts of a finished Minecraft short. Runs only on this computer.

## Start

Double-click `start.cmd`. The app opens at http://127.0.0.1:4310. Keep the black window open while you work, and close it to stop.

If it says the screens are not built, run `npm ci` and `npm run build` in the `web` folder.

## What it reads and writes

| What | Where | Changed by the app |
| --- | --- | --- |
| Original sounds, voice, words and finished video | engine `projects/<slug>/` and `out/<slug>/final/` | Never |
| Sounds cut out of the old track | engine `projects/<slug>/audio/sfx_clips/` | Adds files |
| The sound timeline | engine `projects/<slug>/audio/sfx_timeline.json` | Each save |
| The picture without captions | engine `out/<slug>/no-captions/` | Once, when you turn on editable captions |
| Every saved version, preview copies, Quick test copies | `data/` here | Yes |
| New voice recordings and new shots | `data/takes/` and `data/shots/` here | Adds files |
| Exported videos | engine `out/<slug>/studio/` | A new file each time |

The engine is `../claude-shorts-skills/engines/minecraft`.

## Channels

The home screen has two starter channels. Their names, topics, voice notes and look can be changed there. Opening lines you type in are remembered so a later draft can warn you if the title repeats one.

**YouTube draft**, in an open short, uploads the newest exported video as a private draft. If nothing has been exported, it uses the finished video already on disk. It cannot post publicly. Sign-in uses the YouTube uploader already on this computer (`automation/youtube_upload.py`). Each channel keeps its own sign-in. The saved sign-in is never shown.

## Ideas and the queue

The home screen keeps a list of one-line ideas. Put one on a day this week and it stays there. That calendar does not start a Minecraft render.

The queue shows exports, shot renders, new voice lines, private YouTube drafts and TikTok inbox drafts. Only one of those runs at a time.

## TikTok

**TikTok draft**, in an open short, sends the newest exported video to your TikTok inbox. If nothing has been exported, it uses the finished video already on disk. You finish the draft in the TikTok app. It cannot post publicly. The title is remembered here so a repeat can warn you. TikTok asks for the caption when you finish the draft.

Sign-in needs a TikTok developer app with the Content Posting API and the video.upload permission. In that app, register this redirect exactly: `http://127.0.0.1:53682/callback`. The client key and secret stay out of the studio. Each channel keeps its own sign-in. The saved sign-in is never shown.

## The tabs

- **Captions:** change the words, times, colours, size and height. The first time, a project may need a picture without captions, which the engine renders once.
- **Voice:** write new words for one line. The same ElevenLabs voice says them.
- **Shots:** render one shot again after its scene changed in the engine.
- **Clips:** split, trim, delete, move, copy, speed up, freeze and fade parts of the video. Also trims pauses and adds zooms and shakes. The preview plays all of it. **Quick test** makes a small copy with everything in it.
- **Tips:** things worth a second look. Nothing changes until you press Apply.

## Editing clips

The **Clips** row is the order in which the video plays. The voice, captions, sounds and zooms stay with their picture: they move, speed up and disappear with it.

| To do this | Do this |
|---|---|
| Split | `Ctrl+K` at the playhead, or `C` for the razor and click (`V` ends it) |
| Trim | Drag the edge of a clip, or `Q` / `W` to cut off what is before or after the playhead. Drag it outwards to get the picture back |
| Move | Drag a clip. The orange line shows where it lands |
| Delete and close the gap | `Delete` |
| Select several | `Ctrl` or `Shift` and click, `Ctrl+A` for all |
| Copy, cut, paste | `Ctrl+C`, `Ctrl+X`, `Ctrl+V` at the playhead, `D` for a copy right after it |
| Freeze frame | `F`. It lasts a second. Drag its edge to change that |
| Go to the previous or next cut | Up and down arrows |
| Mark a part | `I` and `O` |

- The original video is never changed. At least one second must stay.
- A sound carries on over a cut. It stops where the video jumps back to an earlier moment.
- A sound added during a freeze frame starts when the picture stops.
- The times of a caption or sound are times in the original video once the clips were changed.

**Guide** shows what YouTube Shorts and Instagram Reels cover. Both are approximate. TikTok publishes no fixed numbers, so it has no guide.

## What costs something

- New sounds and new voice lines use ElevenLabs credits. The app asks before each one. It reads the key from the `ELEVENLABS_API_KEY` environment variable when it starts.
- Rendering a shot, or the picture without captions, uses the graphics card. The app does not start while another program keeps the card busy.

Everything else is free and works without a key.

## Check a change

```
.venv\Scripts\python.exe -m pytest tests
cd web
npm test
npm run lint
npm run build
```

## Limits

- A video whose old sounds were saved only as one mix (such as `mc-two-nines`) keeps them as one track. New sounds go on top.
- Such a video also keeps its voice lines as they are.
