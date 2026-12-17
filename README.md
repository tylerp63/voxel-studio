# Voxel Studio

Change the sounds, captions, voice lines, shots and pacing of a finished Minecraft short. Runs only on this computer.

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

## The tabs

- **Captions:** change the words, times, colours, size and height. The first time, a project may need a picture without captions, which the engine renders once.
- **Voice:** write new words for one line. The same ElevenLabs voice says them.
- **Shots:** render one shot again after its scene changed in the engine.
- **Pacing:** trim pauses, cut, speed up, zoom and shake. The preview skips cuts but plays at normal speed. **Quick test** makes a small copy with everything in it.
- **Tips:** things worth a second look. Nothing changes until you press Apply.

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
