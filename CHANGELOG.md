# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [2.1.0](https://github.com/eduardofreitasf/Carjack/compare/v2.0.3...v2.1.0) (2026-12-26)


### Features

* **backup:** add Rust backup inspection and safe restore commands ([ebc0e86](https://github.com/eduardofreitasf/Carjack/commit/ebc0e868f5c4cb9356019d160b6ae911dfc8b651)), closes [#72](https://github.com/eduardofreitasf/Carjack/issues/72)
* **backup:** add safe one-click database backup restore flow ([addc601](https://github.com/eduardofreitasf/Carjack/commit/addc601fb36261d5c1f922f1a8cef9a629b1c907))
* **backup:** add Settings restore backup flow and automated tests ([e920c31](https://github.com/eduardofreitasf/Carjack/commit/e920c310a83a7c769dbc80a686f9f762f021ff83)), closes [#72](https://github.com/eduardofreitasf/Carjack/issues/72)

## [2.0.3](https://github.com/eduardofreitasf/Carjack/compare/v2.0.2...v2.0.3) (2026-12-26)


### Bug Fixes

* **expenses:** exclude draft service orders from revenue analytics ([f774a42](https://github.com/eduardofreitasf/Carjack/commit/f774a42f57e534636f8f574233c65f5f0e69ec94))
* **expenses:** exclude draft service orders from revenue analytics ([e6978c3](https://github.com/eduardofreitasf/Carjack/commit/e6978c358bae30f4997e2bc69a38d8b5d5663442)), closes [#78](https://github.com/eduardofreitasf/Carjack/issues/78)

## [2.0.2](https://github.com/eduardofreitasf/Carjack/compare/v2.0.1...v2.0.2) (2026-12-26)


### Bug Fixes

* **deps:** align Tauri npm plugin versions with Rust crates ([1c547bd](https://github.com/eduardofreitasf/Carjack/commit/1c547bd545060b8ad2fdf21eb8f2c05484636ee0))
* **deps:** align Tauri npm plugin versions with Rust crates ([d223b73](https://github.com/eduardofreitasf/Carjack/commit/d223b73a13897097ed811c37d087497de0fa127e))
* **deps:** promote Tauri plugin version alignment from development to main ([1af879c](https://github.com/eduardofreitasf/Carjack/commit/1af879c1722988baeebb47e1881027975eb254b2))

## [2.0.1](https://github.com/eduardofreitasf/Carjack/compare/v2.0.0...v2.0.1) (2026-12-26)


### Bug Fixes

* **app:** harden SQL allowlisting, CSV handling, logo validation, and keychain UI ([02a22a9](https://github.com/eduardofreitasf/Carjack/commit/02a22a946f9d09c20806d7c30fd8574bee619e3b)), closes [#63](https://github.com/eduardofreitasf/Carjack/issues/63)
* **app:** harden text inputs, hex colors, LIKE search, and PDF/CSV edge cases ([5fa8c76](https://github.com/eduardofreitasf/Carjack/commit/5fa8c76edc7b6336ac15effa5dd749a7f42e7a66)), closes [#63](https://github.com/eduardofreitasf/Carjack/issues/63)
* **backend:** harden Rust backups, OS keychain secrets, and SQLite transactions ([dd8e6dd](https://github.com/eduardofreitasf/Carjack/commit/dd8e6ddb992344cf35d83b342d5d4ca790273f40)), closes [#63](https://github.com/eduardofreitasf/Carjack/issues/63)
* **security:** address CodeRabbit review findings for DB path, backups, and keychain ([8e2bdb1](https://github.com/eduardofreitasf/Carjack/commit/8e2bdb1915894ea808d68cb54228e1fcc3b88dd5))
* **security:** comprehensive security review and hardening for app, SQL, and Tauri backend ([fd554fa](https://github.com/eduardofreitasf/Carjack/commit/fd554faab1f7700735660c36f79228454157d1c8))
* **security:** enforce strict offline CSP and least-privilege capabilities ([14c855d](https://github.com/eduardofreitasf/Carjack/commit/14c855dac59729f03c7752a432ab9abc859b3bbe)), closes [#63](https://github.com/eduardofreitasf/Carjack/issues/63)
* **security:** merge security review and hardening from development into main ([a906438](https://github.com/eduardofreitasf/Carjack/commit/a90643895e3632a070ba2502ecb86c3c78cb895b))
* **security:** resolve CodeRabbit review findings for DB path, backups, and keychain ([d3fbe53](https://github.com/eduardofreitasf/Carjack/commit/d3fbe5344497c229d0dbdc62ed4f9a3728e756a6)), closes [#63](https://github.com/eduardofreitasf/Carjack/issues/63)

## [2.0.0](https://github.com/eduardofreitasf/Carjack/compare/v1.3.0...v2.0.0) (2026-12-15)


### Features

* **website:** rebrand landing page to Carjack ([806f649](https://github.com/eduardofreitasf/Carjack/commit/806f6497dc4a532672505170b8fafc42e39a03c4))


### Miscellaneous Chores

* release 2.0.0 ([8870bfe](https://github.com/eduardofreitasf/Carjack/commit/8870bfeed1d93e235722a816302e7d178d95326c))

## [1.3.0](https://github.com/eduardofreitasf/MechanicPro/compare/v1.2.0...v1.3.0) (2026-08-14)


### Features

* automated backups ([cf23241](https://github.com/eduardofreitasf/MechanicPro/commit/cf232410414a7d0308ee1c18cbf1d68cd2cd1ce2))
* **backend:** add local and email database backup commands ([aed20c2](https://github.com/eduardofreitasf/MechanicPro/commit/aed20c28bf99070dfe3811aefb8b4541f0db8b41))
* **settings:** add automated backup scheduler and UI configuration ([2c58325](https://github.com/eduardofreitasf/MechanicPro/commit/2c583252f2f20ec6f72440c6d00a7c41ff958cfb))
* **settings:** create modular settings form and utility components ([bddc809](https://github.com/eduardofreitasf/MechanicPro/commit/bddc80951be5f6b47446d6cb061a2201f21cd5b3))

## [1.2.0](https://github.com/eduardofreitasf/MechanicPro/compare/v1.1.0...v1.2.0) (2026-08-13)


### Features

* **db:** add database support and statistics exclusion for draft service orders ([6cc69a9](https://github.com/eduardofreitasf/MechanicPro/commit/6cc69a9101778a0bd1e279e35e435d474205d1c7))
* service drafts ([21454da](https://github.com/eduardofreitasf/MechanicPro/commit/21454da38f3b8e9109c384a932a0deb2e49fc519))
* **services:** add activeTab store support, editing routes, and history badges ([bf8f9dd](https://github.com/eduardofreitasf/MechanicPro/commit/bf8f9ddebeb3bcebc2772c4822a80ee2486dbe15))
* **services:** implement draft tabs, edit forms, details and styling layout fixes ([d264896](https://github.com/eduardofreitasf/MechanicPro/commit/d264896e14a4ee83a7e38a3b724f23826afd5724))

## [1.1.0] - 2026-06-15

### Added
- Expenses management module featuring full CRUD operations, list filtering, and monthly expense analytics.
- PDF template settings configuration page with live preview capabilities.
- Customizable print layouts for service orders, allowing customization of company branding, colors, and layout options.
- Collapsible sidebar navigation for improved screen space.
- CSV import and export functionality for expenses data.
- Options to hide labor price and individual item prices in customer-facing invoices.

### Fixed
- Expense lists now display dates consistently in `dd/mm/yyyy` format.
- Resolved minor settings synchronization issues.

## [1.0.0] - 2026-05-01

### Added
- Initial release of MechanicPro desktop management application.
- Core management modules for Clients, Vehicles, and Service Orders.
- Shop Dashboard summarizing key performance metrics and indicators.
- CSV import and export capabilities for clients and vehicles.
- PDF generation utility for professional service invoices.
- Technical report and user manual documents.
