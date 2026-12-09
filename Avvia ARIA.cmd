@echo off
rem A.R.I.A. - avvio su Windows (senza finestra nera)
cd /d "%~dp0"
where pyw >nul 2>nul && (start "" pyw -3 "%~dp0aria.py" & exit /b)
where pythonw >nul 2>nul && (start "" pythonw "%~dp0aria.py" & exit /b)
where py >nul 2>nul && (start "" /min py -3 "%~dp0aria.py" & exit /b)
echo Python 3 non trovato. Installalo da https://www.python.org/downloads/ (spunta "Add python.exe to PATH")
echo oppure esegui in PowerShell:  irm https://acode.it/aria/install.ps1 ^| iex
pause
