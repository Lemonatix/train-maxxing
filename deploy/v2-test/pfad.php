<?php
// Zeigt den absoluten Pfad dieses Ordners auf dem Server - für AuthUserFile
// in der .htaccess (siehe ANLEITUNG.md). Nach public/ hochladen, einmal
// aufrufen, Pfad abschreiben, Datei WIEDER LÖSCHEN.
header('Content-Type: text/plain; charset=utf-8');
echo __DIR__, "\n";
