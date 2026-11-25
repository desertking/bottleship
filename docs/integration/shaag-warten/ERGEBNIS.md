# Shaag Chess 3D – Bildrate und Gastdurchsatz

Branch `perf/shaag-wait`, Basis `ab682f2f` von `kern/b51-buendel`, Kandidat `9f9f8bc1`.

Die Betreiberprofile zeigen vor allem CPU-Zeit in der OpenGL-Emulation. Der Gast führt je Bild vergleichsweise wenige x86-Befehle aus und delegiert viel Arbeit an die OpenGL-Thunks. Der Kandidat reduziert die CPU-Arbeit beim Picking mit Client-Arrays um **16,0 % im Mikrobenchmark**. Eine höhere Rate sichtbar geänderter Spielbilder oder ein flüssigerer Zeiger auf der Betreiber-GPU ist bisher nicht nachgewiesen.

## Was den Hauptthread beschäftigt

Fenster `shaagnocfg-bs-20261123-ab682f2f-20261125081249-2.json` aus der Betreiberserie vom 25. November, etwa 30 s, echte GPU, Profiler und Interaktionsmessung aktiv. `fr` zählt 847 Abstände mit 31,36 ms Mittelwert, 29,50 ms p50 und 43,00 ms p95. Das entspricht **31,9 registrierten Presents/s** während der erfassten Abstände. Das getrennte Kurzfenster `threadWork` misst **4,2 MIPS**, davon 13.300.739 Gastbefehle in Thread 1 und 1.472 in Thread 2. Die dort ausgewiesenen 3,18 s für Thread 1 sind Wandzeit während seiner Einplanung und schließen Hostarbeit und eventuelles Parken ein.

| Messpunkt im Betreiberprofil | Aufrufe | Zeit im Profiler |
| --- | ---: | ---: |
| `opengl32:glCallList` | 192.780 | 11.344 ms |
| `opengl32:glMaterialfv` | 824.280 | 3.541 ms |
| `gdi32:SwapBuffers` | 844 | 1.989 ms |
| `opengl32:glRenderMode` | 1.588 | 6 ms |
| `opengl32:glSelectBuffer` | 794 | 3 ms |
| `user32:DispatchMessageA` | 31 | 2 ms |

Die `glSelectBuffer`- und `glRenderMode`-Zähler entsprechen ungefähr einem Auswahlpass pro Swap. Der Zeitaufwand des Auswahlpasses steckt vor allem in den Zeichenoperationen zwischen den beiden `glRenderMode`-Aufrufen. Die aggregierte Zeit von `glCallList` enthält sowohl Render- als auch Auswahlaufrufe. Die Profilerzeilen dürfen wegen verschachtelter Aufrufe und unterschiedlicher Messfenster nicht als exakte Wandzeitpartition addiert werden.

- **GL-Sync und Readback.** Shaags Importtabelle enthält weder `glReadPixels` noch `glFinish`. Der geladene Kern behandelt `glFlush` synchron ohne GPU-Roundtrip. `GL_SELECT` clippt die Geometrie im Worker und schreibt Trefferdaten direkt in Gast-RAM. `glRenderMode` beendet die Trefferaufzeichnung. [OpenGL 1.3, Abschnitt 5.2](https://registry.khronos.org/OpenGL/specs/gl/glspec13.pdf)
- **SwapBuffers und Present.** Der Thunk kodiert und übergibt die GPU-Befehle auf dem Aufrufpfad. Der Screenshot-Spiegel hängt einen GPU-zu-GPU-Kopiervorgang an. Der Pfad wartet weder auf `mapAsync` noch auf `onSubmittedWorkDone`. Der gemessene Aufruf kostet im Mittel 2,36 ms einschließlich CPU-Arbeit und WebGPU-Aufrufen. Treiber-Backpressure innerhalb eines Aufrufs oder Verzögerungen im Browser-Compositor lassen sich daraus nicht herausrechnen. Der erfasste Browsertakt liegt nach dem Start meist bei 60 rAF/s. [WebGPU-Spezifikation](https://www.w3.org/TR/webgpu/#timelines)
- **Sleep, Timer und Nachrichten.** `PeekMessageA(PM_REMOVE)` bei `0x40d0d3` läuft nicht blockierend. Auf dem Pfad ohne Nachricht ruft die Hauptschleife Spiel- und Zeichenarbeit auf. Das Spiel importiert WinMM-Timer, aber kein `Sleep` oder `GetMessage`. Die einzige direkte `WaitForSingleObject`-Stelle bei `0x40d2cb` folgt einem `ShellExecuteExA`-Start im Konfigurationspfad. Im Betreiber-Snapshot ist Thread 1 `RUNNING`, Thread 2 `READY`. Die 11,7 % als geparkt klassifizierten EIP-Stichproben sind über Threads aggregiert und geben weder die Wartezeit von Thread 1 noch ein konkretes Warteobjekt an.
- **Zeiger.** Shaag verwendet `GetCursorPos` und stellt unter anderem die Auswahl im OpenGL-Bild dar. Die vorhandenen Daten messen keine Bewegung-zu-Pixel-Latenz. Ein flüssiger Browser-rAF allein sagt darüber wenig aus.

Im Gast legt die Funktion bei `0x403540` Displaylisten mit `glDrawArrays(GL_TRIANGLES, …)` und einem 32-Byte-Vertexlayout an. Die Aufzeichnung und das spätere Replay stützen sich im Kern weiterhin auf die vorhandenen Listenregeln. Beim Picking benötigte der Array-Aufruf bisher zusätzlich zu den Positionen Farben, Normalen und Texturkoordinaten im interleavten Zwischenpuffer, obwohl der Clipper ausschließlich XYZW liest.

## Änderung und Vergleich

`9f9f8bc1` sammelt bei `GL_SELECT` vier Objektkoordinaten je Vertex in einem wiederverwendeten Puffer. Indexdekodierung und die Vorabprüfung aller aktivierten Arrays laufen weiter. Der Pfad liest Gastpositionen bei jedem Draw und übernimmt die ursprüngliche Primitivtopologie und den vorhandenen Clipper. Die Trefferwörter wurden auch mit nichttrivialem W, indizierten Quads, gesperrten Arrays, veränderten Gastpositionen und einem ungültigen Nebenattribut gegen den vorherigen Pfad verglichen. Außerdem verwendet die Verarbeitung der Vektorparameter für Beleuchtung und Material eine einzige `DataView` über die aktuelle Gastansicht.

| Messung | Vorher | Nachher | Richtung |
| --- | ---: | ---: | --- |
| Echter Betreiberlauf, registrierte Presents/s | 31,9 | — | offen |
| Echter Betreiberlauf, Presents mit geänderten Bildpixeln/s | — | — | offen |
| Echter Betreiberlauf, MIPS | 4,2 | — | offen |
| Lokaler Startausschnitt, Presents mit Draws/s | 381,6 | 506,7 | höher in je einem kurzen Startausschnitt |
| Lokaler Startausschnitt, MIPS | 0,85 | 1,13 | höher in je einem kurzen Startausschnitt |
| Synthetischer Auswahlpass, CPU-Zeit pro Pass | 11,42 ms | 9,60 ms | **−16,0 %** |
| Synthetischer Auswahlpass, Prüfsumme der Treffer | `513588736` | `513588736` | identisch |

Der lokale Startausschnitt erfasst Presents 450–718 mit einer Auswahl von 269/269 CPU-Frames mit Draw-Aufrufen in beiden Armen. Zeitfenster 705 bzw. 531 ms, ungefähr 600.000 Gastbefehle je Arm. Das ist ein kurzer ungebremster Startlauf und hat weder die Dauer noch die Szene einer Spielmessung. Die Zahl misst gezeichnete Arbeit vor der Übergabe an den Compositor. Ein Draw kann identische Pixel erzeugen und mehrere Presents können in ein Browserbild fallen. Im allgemeinen GL-Presenter kann ein leerer Swap außerdem die Present-Seriennummer erhöhen. Die Rate physisch sichtbarer neuer Bilder bleibt damit offen.

Der lokale Browser verwendete das konfigurierte `neu.wgb` mit `HWF.cfg`. Das heruntergeladene Betreiber-WGB enthält diese Datei nicht und startete im frischen Profil das lokal fehlschlagende `Config.exe`. ANGLE/SwiftShader allein führte nach dem Start zu einem Chromium-Abbruch, auch mit JIT aus. SwiftShader-Vulkan lieferte in beiden Builds bis zum gleichen Present-Zähler 718 Daten. Danach antwortete der Worker im Messfenster nicht mehr. Der Frame-Digest-Lauf und der Browser-Screencast lieferten keinen vollständigen Bildvergleich. Die Ursache dieses lokalen Abbruchs ist offen.

Der Mikrobenchmark verwendet 32 Dreiecks-Draws mit je 750 Vertices, 32-Byte-Layout mit Position, Normale und Texturkoordinaten, wechselndem Pick-Ausschnitt und einem Namen je Draw. Er verwendet den tatsächlichen Client-Array-Pfad ohne GPU, mit drei Aufwärmpaaren und sechs gemessenen 80-Pass-Batches je Arm in wechselnder Reihenfolge. Die Materialänderung ist in diesem Vergleich nicht enthalten.

## Schalter, AOT und Testlinks

- `__noGlSelectionPositionGather=true` schaltet im Kandidaten den bisherigen Selection-Gather wieder ein. Standard `false`. Der Schalter ändert nur den TypeScript-Pfad zur Laufzeit.
- Lokal steht der gezielte Build unter `_engine/9f9f8bc1/` im Auftragsverzeichnis. [Lokaler Test mit vorbereitetem WGB](http://127.0.0.1:8765/_engine/9f9f8bc1/?game=dev&load=http%3A%2F%2F127.0.0.1%3A8765%2Fbundle.wgb)
- Die vorgesehene Betreiber-URL setzt eine spätere isolierte Bereitstellung voraus. Der Live-Server wurde nur gelesen. [Vorgesehener Betreiber-Testlink](https://www.spiele-umsonst.de/spieltests/_messung/spiel.html?f=shaagnocfg-bs-20261123&e=9f9f8bc1) · [Kontrollarm mit altem Gather](https://www.spiele-umsonst.de/spieltests/_messung/spiel.html?f=shaagnocfg-bs-20261123&e=9f9f8bc1&wf=__noGlSelectionPositionGather)
- **AOT-Freigabeblocker.** Die beiden lokalen Builds verwenden dasselbe `v86.wasm` mit SHA-256 `a71ee757…` und denselben aus dem laufenden Gast gelesenen JIT-Fingerprint `749561804 / 2169076316`. Der AOT-Schlüssel bindet auch die Bytes des Worker-Skripts. In den lokalen Läufen änderte sich der erwartete Schlüssel von `3bc8b5e5578bb1da` auf `da333ad42ff63063`. Die bestehende Schutzprüfung bleibt aktiv. Alte binäre Pakete bleiben für ihren bisherigen Worker gültig und benötigen für den Kandidaten einen passenden Neuaufbau. Portable Seitenhinweise haben ihren eigenen Fallback. Das unter der Betreiber-Kern-ID angebotene WASM hat zudem einen anderen SHA-256, `80954ec4…`. Vor einem Betreiber-A/B sollten beide Testarme aus derselben bestätigten WASM-Basis gebaut werden. `current.json` und die vorhandenen AOT-Pakete wurden nicht geändert.

## Prüfungen und Risiken

106 gezielte Tests in fünf Dateien bestanden. Beide Vite-Produktionsbuilds, die einmalige abschließende Typprüfung und `git diff --check` bestanden. Tests, Builds und die jeweils einzelnen stummgeschalteten Headless-Browser liefen in den angeforderten systemd-Scopes mit 3 GiB RAM, 2 GiB Swap und Nice 19.

Der wiederverwendete XYZW-Puffer wächst bei großen Client-Arrays und kann parallel zu früher initialisierten Renderpuffern Speicher halten. Der Wechsel kann bei Anwendungen mit anderer Selection-Last einen kleineren Nutzen haben. Der Bibliothekspfad wurde gegen die bisherige Trefferberechnung getestet. Hardware-Framezeiten, Szenenpixel und Mauslatenz müssen im Betreiberlauf überprüft werden.
