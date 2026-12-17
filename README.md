# Voxel Studio

Change the sounds of a finished Minecraft short. Runs only on this computer.

## Start

Double-click `start.cmd`. The app opens at http://127.0.0.1:4310. Keep the black window open while you work, and close it to stop.

If it says the screens are not built, run `npm ci` and `npm run build` in the `web` folder.

## What it reads and writes

| What | Where | Changed by the app |
| --- | --- | --- |
| Original sounds, voice, words and finished video | engine `projects/<slug>/` and `out/<slug>/final/` | Never |
| Sounds cut out of the old track | engine `projects/<slug>/audio/sfx_clips/` | Adds files |
| The sound timeline | engine `projects/<slug>/audio/sfx_timeline.json` | Each save |
| Every saved version, preview copies | `data/` here | Yes |
| Exported videos | engine `out/<slug>/studio/` | A new file each time |

The engine is `../claude-shorts-skills/engines/minecraft`.

## New AI sounds

New sounds come from ElevenLabs and cost credits, so the app asks before each one. It reads the key from the `ELEVENLABS_API_KEY` environment variable when it starts. Without a key, everything else works.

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
- Captions, safe zones and pacing are not here yet.
