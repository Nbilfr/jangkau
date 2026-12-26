# Sumber data

Jadwal GTFS Prasarana Malaysia, diterbitkan data.gov.my dengan lisensi [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/deed.id). Diunduh 27 Desember 2026.
Keterangan resmi: https://developer.data.gov.my/realtime-api/gtfs-static

| Berkas | SHA-256 |
| --- | --- |
| rapid-bus-kl.zip | `f104c4f595703c4c71993c4416e4891f5ff44c237135a349447695da975513ad` |
| rapid-bus-mrtfeeder.zip | `aab62eb9b7a0f1b2dc438e678b9caa1d1d17fb80359893adc10c982f285da17c` |
| rapid-rail-kl.zip | `07dc2483d9164a52e0e162ef1ba9aae44078a07faba161e2d3d6e48d39d015f1` |

Berkas di folder ini tidak diubah. Perubahan dilakukan `pipeline/build.ts`: hanya layanan 27 dan 28 Desember 2026 yang diambil, nama halte dirapikan, jalur BRT yang tercatat dua kali dibuang satu, dan perjalanan tanpa jam dilewati.
