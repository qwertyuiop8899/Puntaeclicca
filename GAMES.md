# Catalogo Giochi / ROM (`data/games/`)

Questo file documenta tutti i **19 titoli** configurati sull'istanza originale, con **ID cartella**, **engine ScummVM**, **versione/edizione**, **file principali** ed **MD5 del file di rilevamento**, così da poter recuperare esattamente le stesse versioni (e mantenere compatibili i salvataggi) su qualsiasi nuova VPS.

> I file binari dei giochi non sono inclusi nel repository per dimensione e copyright. Ogni gioco va inserito in `data/games/<id-cartella>/` (oppure caricato dal pannello `/admin`).

---

## Elenco completo dei 19 giochi

| # | Titolo | Cartella (`data/games/<id>`) | Engine ScummVM | Edizione / Lingua | Dimensione | File principali | File detector & MD5 |
|---|---|---|---|---|---:|---|---|
| 1 | **Beneath a Steel Sky** | `beneath-a-steel-sky` | `sky` | CD Talkie / Italiano (`1994`, Revolution / UnionCity) | 69.5 MiB | `sky.dsk`, `sky.cpt`, `sky.dnr` | `sky.dnr` (`2484982a89dec770c7e283fb0081eba2`) |
| 2 | **Broken Sword - The Shadow of the Templars** | `broken-sword-the-shadow-of-the-templars` | `sword1` | PC CD / Italiano (`1996`, Revolution Software) | 1113.1 MiB | `SPEECH/SPEECH1.CLU`, `SPEECH/SPEECH2.CLU`, `CLUSTERS/*.CLU` | `CLUSTERS/SWORDRES.RIF` (`dccc1247dd239f6a1a1e045a3e957266`) |
| 3 | **Broken Sword II - The Smoking Mirror** | `broken-sword-ii-the-smoking-mirror` | `sword2` | PC CD / Italiano (`1997`, Revolution Software) | 1363.2 MiB | `speech1.clu`, `speech2.clu`, `speech.clu`, `Music1.clu`, `Music2.clu`, `*.smk` | `Cluster.tab` (`4a5d8ff99ef80db589fcc5d6e54011f3`) |
| 4 | **Broken Sword 2.5 - The Return of the Templars** | `broken-sword-2-5-the-return-of-the-templ` | `sword25` | Fan Made v1.0 / Italiano (`2008`, MindFactory) | 797.1 MiB | `data.b25c`, `lang_en.b25c`, `lang_it.b25c`, `patch000.b25c` | `bsengine.exe` (`5aa525cbe613ca6f4076cc6b3a2c68f3`) |
| 5 | **Flight of the Amazon Queen** | `flight-of-the-amazon-queen` | `queen` | Freeware CD Talkie (`queen.1c`) / Italiano (`1995`, Renegade) | 93.8 MiB | `queen.1c` | `queen.1c` (`e8b06af43f6eb3bcfbf2a0d0f40eff46`) |
| 6 | **Full Throttle** | `full-throttle` | `scumm_7_8` (`ft`) | PC CD / Italiano (`1995`, LucasArts) | 486.2 MiB | `FT.LA0`, `FT.LA1`, `MONSTER.SOU`, `VIDEO/*.SAN` | `BOOTFULL.EXE` (`17e143d79aabe688b9bef7329422da80`) |
| 7 | **Indiana Jones and the Fate of Atlantis** | `indiana-jones-and-the-fate-of-atlantis` | `scumm` (`atlantis`) | PC CD Talkie / Italiano (`1992`, LucasArts) | 152.5 MiB | `ATLANTIS.000`, `ATLANTIS.001`, `MONSTER.SOU` | `ATLANTIS.000` (`6a218dd9125ff15a1f840770a2c4a05d`) |
| 8 | **Indiana Jones and the Last Crusade** | `indiana-jones-and-the-last-crusade-the-g` | `scumm` (`indy3`) | VGA / FM-TOWNS / CD audio OGG + `CDDA.SOU` / Italiano (`1989`, LucasArts) | 371.8 MiB | `00.LFL`–`*.LFL`, `cd_music_rip/CDDA.SOU`, `cd_music_ogg/Track*.ogg` | `00.LFL` (`b27efc535df2bc2db998947c15ce57fb`) |
| 9 | **Loom** | `loom` | `scumm` (`loom`) | PC CD / Talkie (`CDDA.SOU`) / Italiano (`1990`, LucasArts) | 280.4 MiB | `000.LFL`, `Disk01.lec`, `CDDA.SOU`, `LOOM.EXE` | `000.LFL` (`b69646f624cf4b703475c3e6ad8574f8`) |
| 10 | **Maniac Mansion** | `maniac-mansion` | `scumm` (`maniac`) | Enhanced v2 DOS / Italiano (`1987`, LucasArts) | 0.7 MiB | `00.LFL`–`*.LFL`, `MANIAC.exe` | `00.LFL` (`87f6e8037b7cc996e13474b491a7a98e`) |
| 11 | **Maniac Mansion - Day of the Tentacle** | `maniac-mansion-day-of-the-tentacle` | `scumm` (`tentacle`) | PC CD Talkie / Italiano (`1993`, LucasArts) | 268.3 MiB | `TENTACLE.000`, `TENTACLE.001`, `MONSTER.SOU`, `MANIAC/*.LFL` | `MANIAC/00.LFL` (`87f6e8037b7cc996e13474b491a7a98e`) |
| 12 | **Maniac Mansion Deluxe** | `maniac-mansion-deluxe` | `ags` (`maniacmansiondeluxe`) | Remake Fan Made AGS v1.4 / Italiano (`2004`, LucasFan Games) | 17.8 MiB | `Maniac.exe`, `autorun.exe`, `Maniac.001`–`004`, `*.tra` | `autorun.exe` (`54383cdf27dff8478fd1f6c194cc7e2a`) |
| 13 | **The Secret of Monkey Island (VGA)** | `monkey1` | `scumm` (`monkey`) | DOS Floppy VGA / Italiano (`1990`, Lucasfilm Games) | 4.4 MiB | `000.LFL`, `DISK01.LEC`–`DISK04.LEC`, `MONKEY.EXE` | `000.LFL` (`66fd5ff9a810dfeb6d6bdada18221140`) |
| 14 | **The Secret of Monkey Island (CD / SE Talkie)** | `the-secret-of-monkey-island` | `scumm` (`monkey`) | CD / Ultimate Talkie Edition (`monster.sou` + `cd_music_ogg` / `se_music_ogg`) / Italiano (`1990`, LucasArts) | 260.4 MiB | `monkey.000`, `monkey.001`, `monster.sou`, `cd_music_ogg/`, `se_music_ogg/` | `monkey.000` (`b491354a66a6ffce4064b5cfb824b8e9`) |
| 15 | **Monkey Island 2 - LeChuck's Revenge** | `monkey-island-2-lechuck-s-revenge` | `scumm` (`monkey2`) | Ultimate Talkie Edition (`monster.sou`) / Italiano (`1991`, LucasArts) | 264.9 MiB | `monkey2.000`, `monkey2.001`, `monster.sou`, `monkey2.exe` | `monkey2.000` (`4e3d951f396b2bdbfb7db7e4e3fe0aec`) |
| 16 | **The Curse of Monkey Island** | `the-curse-of-monkey-island` | `scumm_7_8` (`comi`) | PC 2-CD / Italiano (`1997`, LucasArts) | 1038.7 MiB | `COMI.LA0`, `COMI.LA1`, `COMI.LA2`, `RESOURCE/VOXDISK1-2.BUN`, `RESOURCE/MUSDISK1-2.BUN`, `RESOURCE/*.SAN` | `COMI.EXE` (`78e1a0a7a7fe8688ac73e6f90953892a`) |
| 17 | **Myst** | `myst` | `mohawk` (`myst`) | PC Windows / MPC (`MYST.DAT` + `QTW/`) / Italiano (`1993`, Cyan) | 571.3 MiB | `MYST.DAT`, `CHANNEL.DAT`, `MECHAN.DAT`, `SELEN.DAT`, `STONE.DAT`, `DUNNY.DAT`, `QTW/` | `MYST.DAT` (`ad038533e242045847bed6a3aeaf2a87`) |
| 18 | **Sam & Max Hit the Road** | `sam-max-hit-the-road` | `scumm` (`samnmax`) | PC CD Talkie / Italiano (`1993`, LucasArts) | 205.4 MiB | `SAMNMAX.000`, `SAMNMAX.001`, `MONSTER.SOU`, `SAMNMAX.RSC` | `DOS4GW.EXE` (`15ff24d641ba6ad318362935147bc2fb`) |
| 19 | **The Dig** | `the-dig` | `scumm_7_8` (`dig`) | PC CD / Italiano (`1995`, LucasArts) | 601.0 MiB | `DIG.LA0`, `DIG.LA1`, `DIGMUSIC.BUN`, `DIGVOICE.BUN`, `VIDEO/*.SAN` | `ALLBOOT.EXE` (`d96c57bfbf6a37029dcd1e7106c7d38a`) |

---

## Categorie configurate (`data/games/.categories.json`)

- **Monkey Island**: `monkey1`, `the-secret-of-monkey-island`, `monkey-island-2-lechuck-s-revenge`, `the-curse-of-monkey-island`
- **LucasArts**: `sam-max-hit-the-road`, `full-throttle`, `the-dig`, `maniac-mansion`, `maniac-mansion-deluxe`, `maniac-mansion-day-of-the-tentacle`, `indiana-jones-and-the-last-crusade-the-g`, `indiana-jones-and-the-fate-of-atlantis`, `loom`
- **Broken Sword**: `broken-sword-the-shadow-of-the-templars`, `broken-sword-ii-the-smoking-mirror`, `broken-sword-2-5-the-return-of-the-templ`
