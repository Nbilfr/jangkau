# Data sources

Downloaded on 27 December 2026. The archives in `data/gtfs` are unmodified.

| File | Publisher | License | SHA-256 |
| --- | --- | --- | --- |
| transjakarta.zip | [PT Transportasi Jakarta](https://ppid.transjakarta.co.id/informasi/berkala) | [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) | `6f0c4f9161f3e930efe72d0cefc205dcbcb5fd74d9b8f013a3343d23131fc297` |
| krl-jabodetabek.zip | [ModaHub by PetakPeta](https://github.com/ModaHub-PetakPeta/indonesia-train-gtfs) | [ODbL 1.0](https://opendatacommons.org/licenses/odbl/1-0/) | `c9253bf103587268f9e382d9acc659243c2bd948139adf7a85350d54caaf4844` |
| mrt-jakarta.zip | ModaHub by PetakPeta | ODbL 1.0 | `24b8e8e4f24105ba70782cdb1ae0ed30a0e939e4e3c73ea8a478da0caaed57fd` |
| lrt-jakarta.zip | ModaHub by PetakPeta | ODbL 1.0 | `db0ed9cd8c8335ee2fb1f2efe7c38686dd68b1402b93b48599a60d2b208c41fa` |
| lrt-jabodebek.zip | ModaHub by PetakPeta | ODbL 1.0 | `10d6383894b375d47108ee4328bab0b4917f636672380c84b10bc2e3cde1194b` |
| ka-bandara.zip | ModaHub by PetakPeta | ODbL 1.0 | `d8ad9edfdaca7ff398b26c240c5d4764a52f2c938dff59de2c8d08c6c9fb0850` |

Attribution required by the publishers:

- GTFS Static Transjakarta © 2026 oleh PT Transportasi Jakarta dilisensikan di bawah CC BY 4.0
- Rail data: ModaHub by PetakPeta (modahub.petakpeta.com) and © OpenStreetMap contributors, ODbL 1.0

The rail feeds are compiled by volunteers. They are not published by KAI Commuter, MRT Jakarta, LRT Jakarta, or KAI.

## What `pipeline/build.ts` changes

- Keeps only the services that run on Sunday 27 and Monday 28 December 2026.
- Turns Transjakarta's headways into individual departures, counted from the start of each window. Round-the-clock services continue past midnight.
- Drops the calls at Matraman and Proklamasi on LRT Jakarta, which the feed marks as closed to passengers.
- Splits a KRL station into one stop per platform group where the feed gives a transfer time, so that changing trains costs that time.
- Groups BRT platforms by their parent station, and rail stops with the same name within 600 m.
- Simplifies route shapes and leaves out stretches that a longer variant of the same line already covers.

The result, `public/jaringan/*.jngk`, is a derived database and is available under ODbL 1.0.
