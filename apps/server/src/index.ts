import 'dotenv/config';
import express from 'express';
import cors from 'cors';
import crypto from 'crypto';
import { PrismaClient } from '@prisma/client';
import { z } from 'zod';
import { GoogleGenAI, Type, type FunctionDeclaration } from '@google/genai';

const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });

const prisma = new PrismaClient();
const app = express();

app.use(cors());
app.use(express.json());
app.use(express.static('public'));

async function getUserFromToken(authHeader?: string) {
  if (!authHeader?.startsWith('Bearer ')) return null;
  const token = authHeader.slice('Bearer '.length).trim();
  if (!token) return null;
  return prisma.user.findUnique({ where: { apiToken: token } });
}

app.get('/health', async (_req, res) => {
  try {
    await prisma.$queryRaw`SELECT 1`;
    res.json({ ok: true, service: 'twiggy-genie-api' });
  } catch {
    res.status(500).json({ ok: false, error: 'Database unreachable' });
  }
});

app.get('/api/me', async (req, res) => {
  const user = await getUserFromToken(req.headers.authorization);
  if (!user) return res.status(401).json({ error: 'Invalid or missing token' });
  res.json({
    id: user.id,
    name: user.name,
    city: user.city,
    address: user.address,
    diet: user.diet,
    allergens: user.allergens,
    defaultBudget: user.defaultBudget,
  });
});

app.get('/api/search', async (req, res) => {
  const user = await getUserFromToken(req.headers.authorization);
  if (!user) return res.status(401).json({ error: 'Invalid or missing token' });

  const q = String(req.query.q ?? '').toLowerCase().trim();
  const maxPrice = req.query.maxPrice ? Number(req.query.maxPrice) : user.defaultBudget;
  const diet = String(req.query.diet ?? user.diet).toLowerCase();

  const dishes = await prisma.dish.findMany({
    include: { restaurant: true },
  });

  const filtered = dishes.filter((d) => {
    if (!d.restaurant.isOpen) return false;
    if (diet === 'veg' && !d.isVeg) return false;
    if (diet === 'jain' && !d.isJain) return false;
    if (Number.isFinite(maxPrice) && d.price > maxPrice) return false;

    const dishAllergens = d.allergens.map((a) => a.toLowerCase());
    const userAllergens = user.allergens.map((a) => a.toLowerCase());
    const hasAllergen = userAllergens.some((a) => dishAllergens.includes(a));
    if (hasAllergen) return false;

    if (!q) return true;
    const hay = `${d.name} ${d.description} ${d.restaurant.name} ${d.restaurant.cuisine}`.toLowerCase();
    return hay.includes(q);
  });

  res.json({
    appliedRules: { diet, maxPrice, blockedAllergens: user.allergens },
    results: filtered,
  });
});

app.post('/api/cart/items', async (req, res) => {
  const user = await getUserFromToken(req.headers.authorization);
  if (!user) return res.status(401).json({ error: 'Invalid or missing token' });

  const parsed = z
    .object({ dishId: z.string().min(1), quantity: z.number().int().min(1).max(20) })
    .safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'Invalid cart payload' });

  const dish = await prisma.dish.findUnique({ where: { id: parsed.data.dishId } });
  if (!dish) return res.status(404).json({ error: 'Dish not found' });

  const userAllergens = user.allergens.map((a) => a.toLowerCase());
  if (dish.allergens.some((a) => userAllergens.includes(a.toLowerCase()))) {
    return res.status(400).json({ error: 'Blocked: dish contains your saved allergen' });
  }

  const item = await prisma.cartItem.upsert({
    where: { userId_dishId: { userId: user.id, dishId: dish.id } },
    update: { quantity: parsed.data.quantity },
    create: { userId: user.id, dishId: dish.id, quantity: parsed.data.quantity },
    include: { dish: true },
  });

  res.json({ item });
});

app.post('/api/orders/preview', async (req, res) => {
  const user = await getUserFromToken(req.headers.authorization);
  if (!user) return res.status(401).json({ error: 'Invalid or missing token' });

  const cart = await prisma.cartItem.findMany({
    where: { userId: user.id },
    include: { dish: { include: { restaurant: true } } },
  });
  if (cart.length === 0) return res.status(400).json({ error: 'Cart is empty' });

  const restaurantIds = new Set(cart.map((c) => c.dish.restaurantId));
  if (restaurantIds.size > 1) {
    return res.status(400).json({ error: 'Cart contains dishes from multiple restaurants' });
  }

  const total = cart.reduce((sum, c) => sum + c.dish.price * c.quantity, 0);
  const cartHash = crypto
    .createHash('sha256')
    .update(JSON.stringify(cart.map((c) => [c.dishId, c.quantity])))
    .digest('hex');

  const confirmation = await prisma.orderConfirmation.create({
    data: {
      userId: user.id,
      cartHash,
      total,
      expiresAt: new Date(Date.now() + 10 * 60 * 1000),
    },
  });

  res.json({
    confirmationId: confirmation.id,
    expiresAt: confirmation.expiresAt,
    restaurant: cart[0].dish.restaurant.name,
    total,
    items: cart.map((c) => ({
      dishId: c.dishId,
      name: c.dish.name,
      quantity: c.quantity,
      price: c.dish.price,
    })),
  });
});

app.post('/api/orders/place', async (req, res) => {
  const user = await getUserFromToken(req.headers.authorization);
  if (!user) return res.status(401).json({ error: 'Invalid or missing token' });

  const parsed = z.object({ confirmationId: z.string().min(1) }).safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'confirmationId is required' });

  const confirmation = await prisma.orderConfirmation.findUnique({
    where: { id: parsed.data.confirmationId },
  });
  if (!confirmation || confirmation.userId !== user.id) {
    return res.status(404).json({ error: 'Confirmation not found' });
  }
  if (confirmation.usedAt) {
    return res.status(409).json({ error: 'Confirmation already used' });
  }
  if (confirmation.expiresAt.getTime() < Date.now()) {
    return res.status(410).json({ error: 'Confirmation expired; run preview again' });
  }

  const cart = await prisma.cartItem.findMany({
    where: { userId: user.id },
    include: { dish: { include: { restaurant: true } } },
  });
  if (cart.length === 0) return res.status(400).json({ error: 'Cart is empty' });

  const currentHash = crypto
    .createHash('sha256')
    .update(JSON.stringify(cart.map((c) => [c.dishId, c.quantity])))
    .digest('hex');
  if (currentHash !== confirmation.cartHash) {
    return res.status(409).json({ error: 'Cart changed since preview; preview again' });
  }

  const restaurant = cart[0].dish.restaurant;
  const totalAmount = cart.reduce((sum, c) => sum + c.dish.price * c.quantity, 0);

  const order = await prisma.$transaction(async (tx) => {
    await tx.orderConfirmation.update({
      where: { id: confirmation.id },
      data: { usedAt: new Date() },
    });

    const created = await tx.order.create({
      data: {
        userId: user.id,
        restaurantId: restaurant.id,
        status: 'PLACED',
        totalAmount,
        etaMinutes: restaurant.prepTimeMin + 15,
        itemsJson: cart.map((c) => ({
          dishId: c.dishId,
          name: c.dish.name,
          quantity: c.quantity,
          price: c.dish.price,
        })),
        confirmationId: confirmation.id,
      },
    });

    await tx.cartItem.deleteMany({ where: { userId: user.id } });
    return created;
  });

  res.status(201).json({ order });
});

const port = Number(process.env.PORT ?? 4000);
app.post('/mcp', async (req, res) => {
  const user = await getUserFromToken(req.headers.authorization);
  if (!user) return res.status(401).json({ error: 'Invalid or missing token' });

  const { tool, arguments: args = {} } = req.body ?? {};
  if (tool === 'search_dishes') {
    const q = String(args.q ?? '').toLowerCase().trim();
    const dishes = await prisma.dish.findMany({ include: { restaurant: true } });
    const results = dishes.filter((d) => {
      if (!d.restaurant.isOpen) return false;
      if (user.diet === 'veg' && !d.isVeg) return false;
      if (user.diet === 'jain' && !d.isJain) return false;
      const blocked = user.allergens.some((a) =>
        d.allergens.map((x) => x.toLowerCase()).includes(a.toLowerCase())
      );
      if (blocked) return false;
      if (!q) return true;
      return `${d.name} ${d.description} ${d.restaurant.name}`.toLowerCase().includes(q);
    });
    return res.json({ ok: true, results });
  }

  return res.status(400).json({ error: `Unsupported tool: ${String(tool)}` });
});

const genieTools: FunctionDeclaration[] = [
  {
    name: 'search_dishes',
    description: 'Search dishes respecting the user diet, budget, and allergen rules.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        q: { type: Type.STRING, description: 'Optional dish or cuisine keyword' },
        maxPrice: { type: Type.NUMBER, description: 'Optional max price override' },
      },
    },
  },
  {
    name: 'add_to_cart',
    description: 'Add a safe dish to the signed-in user cart after allergen checks.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        dishId: { type: Type.STRING },
        quantity: { type: Type.INTEGER },
      },
      required: ['dishId', 'quantity'],
    },
  },
  {
    name: 'preview_order',
    description: 'Create a temporary order confirmation token for the current cart.',
    parameters: { type: Type.OBJECT, properties: {} },
  },
];

app.post('/api/chat', async (req, res) => {
  const user = await getUserFromToken(req.headers.authorization);
  if (!user) return res.status(401).json({ error: 'Invalid or missing token' });

  const message = String(req.body?.message ?? '').trim();
  if (!message) return res.status(400).json({ error: 'message is required' });
  if (!process.env.GEMINI_API_KEY) {
    return res.status(500).json({ error: 'GEMINI_API_KEY is missing in .env' });
  }

  const contents: Array<Record<string, unknown>> = [{ role: 'user', parts: [{ text: message }] }];
  const executedTools: Array<{ tool: string; result: unknown }> = [];

  for (let turn = 0; turn < 8; turn++) {
    const response = await ai.models.generateContent({
      model: 'gemini-3.5-flash-lite',
      contents,
      config: {
        systemInstruction:
          `You are Twiggy Genie. User diet=${user.diet}, allergens=${JSON.stringify(user.allergens)}, budget=${user.defaultBudget}. ` +
          'Never recommend dishes that violate diet or allergens. Never place an order directly; only preview and ask for confirmationId.',
        tools: [{ functionDeclarations: genieTools }],
      },
    });

    const calls = response.functionCalls ?? [];
    if (calls.length === 0) {
      return res.json({ reply: response.text ?? '', toolsUsed: executedTools });
    }

    const modelParts = response.candidates?.[0]?.content?.parts ?? [];
    contents.push({ role: 'model', parts: modelParts });

    const responseParts = [];
    for (const call of calls) {
      const args = (call.args ?? {}) as Record<string, unknown>;
      let result: unknown;

      if (call.name === 'search_dishes') {
        const q = String(args.q ?? '').toLowerCase().trim();
        const maxPrice = typeof args.maxPrice === 'number' ? args.maxPrice : user.defaultBudget;
        const dishes = await prisma.dish.findMany({ include: { restaurant: true } });
        result = dishes.filter((d) => {
          if (!d.restaurant.isOpen) return false;
          if (user.diet === 'veg' && !d.isVeg) return false;
          if (user.diet === 'jain' && !d.isJain) return false;
          if (d.price > maxPrice) return false;
          const blocked = user.allergens.some((a) =>
            d.allergens.map((x) => x.toLowerCase()).includes(a.toLowerCase())
          );
          if (blocked) return false;
          if (!q) return true;
          return `${d.name} ${d.description} ${d.restaurant.name}`.toLowerCase().includes(q);
        });
      } else if (call.name === 'add_to_cart') {
        const dishId = String(args.dishId ?? '');
        const quantity = Math.max(1, Math.min(20, Number(args.quantity ?? 1)));
        const dish = await prisma.dish.findUnique({ where: { id: dishId } });
        if (!dish) {
          result = { error: 'Dish not found' };
        } else {
          const blocked = user.allergens.some((a) =>
            dish.allergens.map((x) => x.toLowerCase()).includes(a.toLowerCase())
          );
          if (blocked) {
            result = { error: 'Blocked: dish contains saved allergen' };
          } else {
            result = await prisma.cartItem.upsert({
              where: { userId_dishId: { userId: user.id, dishId: dish.id } },
              update: { quantity },
              create: { userId: user.id, dishId: dish.id, quantity },
            });
          }
        }
      } else if (call.name === 'preview_order') {
        const cart = await prisma.cartItem.findMany({
          where: { userId: user.id },
          include: { dish: { include: { restaurant: true } } },
        });
        if (cart.length === 0) {
          result = { error: 'Cart is empty' };
        } else {
          const total = cart.reduce((sum, c) => sum + c.dish.price * c.quantity, 0);
          const cartHash = crypto
            .createHash('sha256')
            .update(JSON.stringify(cart.map((c) => [c.dishId, c.quantity])))
            .digest('hex');
          const conf = await prisma.orderConfirmation.create({
            data: {
              userId: user.id,
              cartHash,
              total,
              expiresAt: new Date(Date.now() + 10 * 60 * 1000),
            },
          });
          result = { confirmationId: conf.id, total, expiresAt: conf.expiresAt };
        }
      } else {
        result = { error: `Unknown tool: ${call.name}` };
      }

      executedTools.push({ tool: call.name ?? 'unknown', result });
      responseParts.push({
        functionResponse: { name: call.name, response: { output: result } },
      });
    }

    contents.push({ role: 'user', parts: responseParts });
  }

  return res.json({ reply: 'Reached tool step limit.', toolsUsed: executedTools });
});

app.post('/api/orders/confirm', async (req, res) => {
  const user = await getUserFromToken(req.headers.authorization);
  if (!user) return res.status(401).json({ error: 'Invalid or missing token' });

  const confirmationId = String(req.body?.confirmationId ?? '').trim();
  if (!confirmationId) {
    return res.status(400).json({ error: 'confirmationId is required' });
  }

  const conf = await prisma.orderConfirmation.findUnique({
    where: { id: confirmationId },
  });

  if (!conf || conf.userId !== user.id) {
    return res.status(404).json({ error: 'Confirmation not found' });
  }

  if (conf.usedAt) {
    return res.status(409).json({ error: 'Confirmation already used' });
  }

  if (conf.expiresAt < new Date()) {
    return res.status(400).json({ error: 'Confirmation expired. Preview order again.' });
  }

  const cart = await prisma.cartItem.findMany({
    where: { userId: user.id },
    include: { dish: { include: { restaurant: true } } },
  });

  if (cart.length === 0) {
    return res.status(400).json({ error: 'Cart is empty' });
  }

  const currentHash = crypto
    .createHash('sha256')
    .update(JSON.stringify(cart.map((c) => [c.dishId, c.quantity])))
    .digest('hex');

  if (currentHash !== conf.cartHash) {
    return res.status(409).json({
      error: 'Cart changed after preview. Call preview_order again.',
    });
  }

  const restaurant = cart[0].dish.restaurant;
  const totalAmount = cart.reduce((sum, c) => sum + c.dish.price * c.quantity, 0);

  const order = await prisma.$transaction(async (tx) => {
    await tx.orderConfirmation.update({
      where: { id: conf.id },
      data: { usedAt: new Date() },
    });

    const created = await tx.order.create({
      data: {
        userId: user.id,
        restaurantId: restaurant.id,
        status: 'PLACED',
        totalAmount,
        etaMinutes: restaurant.prepTimeMin + 15,
        itemsJson: cart.map((c) => ({
          dishId: c.dishId,
          name: c.dish.name,
          quantity: c.quantity,
          price: c.dish.price,
        })),
        confirmationId: conf.id,
      },
    });

    await tx.cartItem.deleteMany({ where: { userId: user.id } });
    return created;
  });

  return res.json({ ok: true, order });
});
const STATUS_FLOW = ['PLACED', 'PREPARING', 'OUT_FOR_DELIVERY', 'DELIVERED'];

app.post('/api/orders/:id/advance', async (req, res) => {
  const user = await getUserFromToken(req.headers.authorization);
  if (!user) return res.status(401).json({ error: 'Invalid or missing token' });

  const order = await prisma.order.findUnique({ where: { id: req.params.id } });
  if (!order || order.userId !== user.id) {
    return res.status(404).json({ error: 'Order not found' });
  }

  const idx = STATUS_FLOW.indexOf(order.status);
  const nextStatus = idx >= 0 && idx < STATUS_FLOW.length - 1 ? STATUS_FLOW[idx + 1] : order.status;

  const updated = await prisma.order.update({
    where: { id: order.id },
    data: { status: nextStatus },
  });
  return res.json({ ok: true, order: updated });
});

app.listen(port, () => {
  console.log(`Twiggy Genie API running on http://localhost:${port}`);
});