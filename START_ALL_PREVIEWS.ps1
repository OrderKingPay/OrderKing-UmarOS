# ==============================================================================
# ORDERKINGPAY — START ALL PREVIEW SERVERS
# ==============================================================================
Write-Host "Starting OrderKing Production Preview Servers..." -ForegroundColor Cyan
Start-Process powershell -ArgumentList "-NoExit", "-Command", "cd c:\Users\hasan\OrderKing\HDmaster; pnpm preview"
Start-Process powershell -ArgumentList "-NoExit", "-Command", "cd c:\Users\hasan\OrderKing\orderking-customers; pnpm preview"
Start-Process powershell -ArgumentList "-NoExit", "-Command", "cd c:\Users\hasan\OrderKing\orderking-riders; pnpm preview"
Start-Process powershell -ArgumentList "-NoExit", "-Command", "cd c:\Users\hasan\OrderKing\orderking-partners; pnpm preview"
