# v2.0 privat testen – auf einer Subdomain mit Passwort (IONOS)

Ziel: `https://v2.mika-riesterer.de/` zeigt den Stand von Branch `v2.0`,
nur mit Benutzername und Passwort. Die normale Seite
(`mika-riesterer.de/train-maxxing/public/`) bleibt, wie sie ist.

Eigene Subdomain heißt eigene Herkunft im Browser: eigener Service Worker,
eigener Zwischenspeicher, eigene gemerkte Reisen und Einstellungen. Die
Testversion kommt der normalen Seite nicht in die Quere.

## 1. Ordner auf dem Webspace

Neben `/train-maxxing/` einen Ordner `/train-maxxing-v2/` anlegen und
hineinladen (mit `git switch v2.0` lokal):

```
/train-maxxing-v2/
├── .htaccess        ← aus deploy/v2-test/htaccess-vorlage (Schritt 4)
├── .htpasswd        ← Passwortdatei (Schritt 3), NICHT ins Repository
└── public/          ← der ganze Ordner public/ von v2.0
```

Zusätzlich in `public/api/`, wie auf der normalen Seite:

- `config.local.php` (die Schlüssel) – eine Kopie der vorhandenen;
- `fcm-service-account.json`, falls vorhanden;
- `data/delfi/` und `data/gb_fares/` (groß, nicht im Repository) – wie
  bei der normalen Seite hochladen;
- `cache/` muss beschreibbar sein (liegt mit `.htaccess` und `.gitkeep` schon
  im Repository; der Inhalt baut sich von selbst auf).

`public/downloads/` braucht es nicht.

## 2. Subdomain bei IONOS

Im IONOS-Kundenbereich unter „Domains & SSL“ bei `mika-riesterer.de` eine
Subdomain anlegen, z. B. `v2`. Als Ziel den Webspace mit dem Ordner
**`/train-maxxing-v2/public`** wählen (nicht `/train-maxxing-v2`, sonst läge
die Passwortdatei im Netz).

Wichtig: für die Subdomain **SSL aktivieren**. Ohne HTTPS leitet die Seite
um, und Standort und Service Worker gehen nicht. Bis das Zertifikat aktiv
ist, kann es eine Weile dauern.

## 3. Passwortdatei

Lokal im Terminal (fragt zweimal nach dem Passwort; `testerin` durch einen
eigenen Benutzernamen ersetzen):

```bash
printf 'testerin:%s\n' "$(openssl passwd -apr1)" > /tmp/htpasswd-v2
```

Die Datei `/tmp/htpasswd-v2` als `/train-maxxing-v2/.htpasswd` hochladen.
In ihr steht nur ein Hash, nicht das Passwort selbst.

## 4. Pfad eintragen und Schutz einschalten

1. `deploy/v2-test/pfad.php` nach `/train-maxxing-v2/public/pfad.php` laden
   und `https://v2.mika-riesterer.de/pfad.php` aufrufen. Angezeigt wird etwas
   wie `/homepages/12/d123456789/htdocs/train-maxxing-v2/public`.
2. **`pfad.php` gleich wieder löschen.**
3. In `htaccess-vorlage` die Zeile `AuthUserFile` anpassen: der angezeigte
   Pfad, aber mit `/.htpasswd` statt `/public` am Ende, also z. B.
   `AuthUserFile /homepages/12/d123456789/htdocs/train-maxxing-v2/.htpasswd`
   **Bei IONOS `/kunden` davorsetzen**, also
   `AuthUserFile /kunden/homepages/12/d123456789/htdocs/train-maxxing-v2/.htpasswd`:
   PHP sieht den Pfad ohne, Apache braucht ihn mit. Ohne `/kunden` kommt
   nach der Passworteingabe „Internal Server Error“ – auch bei falschem
   Passwort.
4. Als `/train-maxxing-v2/.htaccess` hochladen.

Ab jetzt fragt der Browser nach Benutzername und Passwort.

## 5. Benutzen

- Am Handy die Adresse im Browser öffnen, einmal anmelden – der Browser
  merkt es sich. Über „Zum Startbildschirm hinzufügen“ wie eine App.
- **Aktualisieren:** nur `public/` neu hochladen (bzw. die geänderten
  Dateien). `.htaccess`, `.htpasswd` und `config.local.php` bleiben.
- **Mitteilungen (Push):** brauchen wie auf der normalen Seite einen
  Cronjob, hier auf `/train-maxxing-v2/public/api/push_worker.php`. Ohne ihn
  geht alles andere, nur die Erinnerungen kommen nicht.

## Prüfen, dass der Schutz greift

In einem privaten Fenster `https://v2.mika-riesterer.de/` und
`https://v2.mika-riesterer.de/api/?action=health` aufrufen: beide müssen
nach dem Passwort fragen. `…/manifest.webmanifest` darf ohne Passwort
kommen (nur Name, Farben, Symbol).
