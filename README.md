# Twiggy Genie

AI-powered food ordering backend built with **Node.js, Express, Prisma (PostgreSQL/Neon), Zod, and the `@google/genai` SDK**.

## Features
- **MCP Tool Server (`/mcp`):** Exposes dish search, cart management, and order preview tools.
- **Gemini AI Chat Agent (`/api/chat`):** Orchestrates `gemini-3.5-flash-lite` with tool calling (`search_dishes` -> `add_to_cart` -> `preview_order`) while respecting user dietary and allergen rules.
- **Safe Two-Step Checkout (`/api/orders/confirm`):** Verifies `confirmationId`, expiry timestamp, and SHA-256 `cartHash` before placing an order and clearing the cart inside a Prisma transaction.

## Setup
1. Install dependencies:
   ```powershell
   cd apps/server
   npm install
