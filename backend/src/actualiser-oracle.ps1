# Actualise le fichier Excel Oracle « 02 WIP P1 » (bouton « Actualiser depuis Oracle », page Gestion de stock).
# Lancé par le serveur (src/oracle-wip.js) ; Windows avec Excel et la connexion ODBC du fichier (DSN KABLEM_PROD).
#  1. Oracle répond-il ? Essai de connexion ODBC (20 s). Pas de réponse (pas sur le réseau de l'entreprise) : on
#     s'arrête, le fichier n'est pas touché.
#  2. Excel ouvre le fichier en lecture seule, « Actualiser tout » (requête Power Query vers Oracle), et l'enregistre
#     dans -Sortie (une copie) ; le serveur vérifie la copie puis remplace le fichier.
# Écrit « PID:<n> » (Excel) puis, en dernière ligne, le résultat en JSON.
param(
  [Parameter(Mandatory = $true)][string]$Fichier,
  [Parameter(Mandatory = $true)][string]$Sortie,
  [string]$Dsn = 'KABLEM_PROD'
)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
function Resultat($ok, $code, $message) {
  Write-Output (ConvertTo-Json -Compress @{ ok = $ok; code = $code; message = $message })
}

# 1. Oracle joignable ? (sans mot de passe : « mot de passe manquant » veut dire qu'Oracle a répondu)
$c = New-Object System.Data.Odbc.OdbcConnection("DSN=$Dsn")
$c.ConnectionTimeout = 20
try {
  $c.Open()
  $c.Close()
} catch {
  $m = $_.Exception.Message
  if ($m -match 'IM002') { Resultat $false 'dsn' "La connexion ODBC $Dsn n'existe pas sur le serveur."; exit 0 }
  if ($m -match 'ORA-(12170|12541|12543|12545|12560|12514|12154|12535)') {
    $ora = ([regex]::Match($m, 'ORA-\d+')).Value
    Resultat $false 'reseau' "Oracle ne répond pas depuis le serveur ($ora) : le serveur doit être sur le réseau de l'entreprise."
    exit 0
  }
  # autre erreur (ex. ORA-01005 mot de passe manquant) : Oracle a répondu, Excel utilisera ses identifiants enregistrés
}

# 2. Excel : Actualiser tout
Add-Type -Name W -Namespace KablemOracle -MemberDefinition '[DllImport("user32.dll")] public static extern int GetWindowThreadProcessId(System.IntPtr h, out int p);'
$x = $null
$excelPid = 0
try {
  $x = New-Object -ComObject Excel.Application
  [void][KablemOracle.W]::GetWindowThreadProcessId([System.IntPtr]$x.Hwnd, [ref]$excelPid)
  Write-Output "PID:$excelPid"
  $x.DisplayAlerts = $false
  $x.Visible = $false
  $x.AskToUpdateLinks = $false
  $wb = $x.Workbooks.Open($Fichier, 0, $true)
  $avant = $null
  foreach ($cn in $wb.Connections) {
    try { $cn.OLEDBConnection.BackgroundQuery = $false; $avant = $cn.OLEDBConnection.RefreshDate } catch {}
  }
  $wb.RefreshAll()
  $x.CalculateUntilAsyncQueriesDone()
  $apres = $null
  foreach ($cn in $wb.Connections) { try { $apres = $cn.OLEDBConnection.RefreshDate } catch {} }
  if ($null -ne $avant -and $null -ne $apres -and $apres -le $avant) {
    $wb.Close($false)
    Resultat $false 'actualisation' "Excel n'a pas pu actualiser les données Oracle (identifiants ou requête) : ouvrez le fichier sur le serveur et faites Données > Actualiser tout pour voir l'erreur."
    exit 0
  }
  $wb.SaveAs($Sortie, 51)
  $wb.Close($false)
  Resultat $true 'ok' 'Fichier actualisé depuis Oracle.'
} catch {
  Resultat $false 'excel' ("Excel : " + $_.Exception.Message)
} finally {
  if ($x) { $x.Quit(); [void][System.Runtime.InteropServices.Marshal]::ReleaseComObject($x) }
  if ($excelPid) { Start-Sleep -Milliseconds 500; Get-Process -Id $excelPid -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue }
}
