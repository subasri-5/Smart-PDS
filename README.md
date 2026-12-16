# SmartPDS — Node.js Edition

Combined Smart Public Distribution System using:

**HTML + CSS + JavaScript + Node.js + Express + MySQL**

## Features
- Admin / FPS Dealer / Beneficiary roles
- Beneficiary and ration-card management
- Monthly quota and entitlement tracking
- FPS center directory
- Inventory and low-stock alerts
- Verified ration distribution workflow
- Demo OTP / biometric verification
- Digital printable receipt
- Transaction history
- Analytics
- Grievance management
- Responsive UI

## Setup

### 1. Requirements
- Node.js 18+ recommended
- MySQL 8+ / MariaDB
- No Apache required

### 2. Database
Create/import the database:
- Open MySQL/phpMyAdmin
- Import `database/smartpds.sql`

The SQL creates the `smartpds` database and sample data.

### 3. Install packages
Open Command Prompt in this folder:

```bash
npm install
```

### 4. Start
```bash
npm start
```

Open:
`http://localhost:3000`

For development:
```bash
npm run dev
```

## Demo login
- Admin: `admin` / `admin123`
- FPS Dealer: `dealer` / `dealer123`
- Beneficiary: `beneficiary` / `beneficiary123`

## Optional environment variables
- `DB_HOST=localhost`
- `DB_USER=root`
- `DB_PASSWORD=`
- `DB_NAME=smartpds`
- `SESSION_SECRET=change-this-secret`
- `PORT=3000`

## Architecture

Browser
→ HTML/CSS/JavaScript
→ Node.js / Express REST API
→ MySQL
→ SmartPDS database

The verification screen is a prototype simulation only; it does not connect to UIDAI or a real biometric device.
