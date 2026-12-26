import { PrismaClient } from '@prisma/client';
import crypto from 'crypto';

const prisma = new PrismaClient();

function hashPassword(password: string) {
  return crypto.createHash('sha256').update(password).digest('hex');
}

async function main() {
  const users = [
    {
      email: 'veg.demo@twiggy.local',
      passwordHash: hashPassword('DemoPass123!'),
      name: 'Aarav Veg',
      city: 'Hyderabad',
      address: 'Kukatpally, Hyderabad',
      diet: 'veg',
      allergens: ['peanuts'],
      defaultBudget: 400,
      apiToken: 'token-veg-demo-123',
    },
    {
      email: 'nonveg.demo@twiggy.local',
      passwordHash: hashPassword('DemoPass123!'),
      name: 'Meera Rao',
      city: 'Hyderabad',
      address: 'Banjara Hills, Hyderabad',
      diet: 'nonveg',
      allergens: [],
      defaultBudget: 700,
      apiToken: 'token-nonveg-demo-456',
    },
  ];

  for (const u of users) {
    await prisma.user.upsert({
      where: { email: u.email },
      update: u,
      create: u,
    });
  }

  const restaurants = [
    {
      id: 'rest-deccan-spice',
      name: 'Deccan Spice House',
      city: 'Hyderabad',
      cuisine: 'South Indian',
      rating: 4.5,
      prepTimeMin: 25,
      distanceKm: 2.1,
      isOpen: true,
      description: 'Tiffins, meals, and regional curries.',
    },
    {
      id: 'rest-royal-biryani',
      name: 'Royal Biryani Co.',
      city: 'Hyderabad',
      cuisine: 'Hyderabadi',
      rating: 4.3,
      prepTimeMin: 35,
      distanceKm: 4.2,
      isOpen: true,
      description: 'Dum biryanis and kebabs.',
    },
  ];

  for (const r of restaurants) {
    await prisma.restaurant.upsert({
      where: { id: r.id },
      update: r,
      create: r,
    });
  }

  const dishes = [
    {
      id: 'dish-masala-dosa',
      restaurantId: 'rest-deccan-spice',
      name: 'Masala Dosa',
      description: 'Crispy dosa with potato masala and coconut chutney.',
      price: 140,
      isVeg: true,
      isJain: false,
      spiceLevel: 'medium',
      allergens: [],
      rating: 4.6,
    },
    {
      id: 'dish-peanut-chutney-idli',
      restaurantId: 'rest-deccan-spice',
      name: 'Idli with Peanut Chutney',
      description: 'Steamed idlis served with roasted peanut chutney.',
      price: 110,
      isVeg: true,
      isJain: true,
      spiceLevel: 'mild',
      allergens: ['peanuts'],
      rating: 4.2,
    },
    {
      id: 'dish-chicken-dum-biryani',
      restaurantId: 'rest-royal-biryani',
      name: 'Hyderabadi Chicken Dum Biryani',
      description: 'Spiced basmati rice layered with chicken.',
      price: 320,
      isVeg: false,
      isJain: false,
      spiceLevel: 'high',
      allergens: [],
      rating: 4.5,
    },
  ];

  for (const d of dishes) {
    await prisma.dish.upsert({
      where: { id: d.id },
      update: d,
      create: d,
    });
  }

  console.log('Seed completed: 2 users, 2 restaurants, 3 dishes.');
}

main()
  .catch((err) => {
    console.error(err);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });