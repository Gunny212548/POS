// Imports the full FAIRFAE CAFE menu (101 items across 6 main categories with inline options)
// into packages/hub/data/hub.db via Hub commands, replacing existing active items.
// Usage: node packages/hub/tools/import-fairfae-menu.mjs [path-to-hub.db]
import fs from 'node:fs';
import path from 'node:path';
import { ulid } from '@pos/shared';
import { openDb } from '../src/db.ts';
import { Hub } from '../src/hub.ts';
import { seedIfEmpty } from '../src/seed.ts';

const satang = (baht) => Math.round(baht * 100);
const opts = (...pairs) => pairs.map(([name, deltaBaht]) => ({ name, price_delta_satang: satang(deltaBaht) }));

const HOT_ICE_FRAPPE = opts(['ร้อน', 0], ['เย็น', 5], ['ปั่น', 10]);
const ICE_FRAPPE = opts(['เย็น', 0], ['ปั่น', 5]);
const MEAT_59_79 = opts(['หมู', 0], ['ไก่', 0], ['เนื้อ', 20], ['ทะเล', 20]);
const SIZE = (diffBaht) => opts(['เล็ก', 0], ['ใหญ่', diffBaht]);

const MENU_DATA = [
  // === 1. อาหารจานเดียว (12 รายการ — station: kitchen) ===
  {
    category: 'อาหารจานเดียว',
    station: 'kitchen',
    name_th: 'ข้าวผัด',
    name_en: 'Fried Rice',
    price: 59,
    options: MEAT_59_79,
  },
  {
    category: 'อาหารจานเดียว',
    station: 'kitchen',
    name_th: 'ข้าวราดกะเพรา',
    name_en: 'Holy Basil Rice',
    price: 59,
    options: MEAT_59_79,
  },
  {
    category: 'อาหารจานเดียว',
    station: 'kitchen',
    name_th: 'ข้าวราดทอดกระเทียม',
    name_en: 'Garlic Pepper Rice',
    price: 59,
    options: MEAT_59_79,
  },
  {
    category: 'อาหารจานเดียว',
    station: 'kitchen',
    name_th: 'ข้าวราดพริกแกง',
    name_en: 'Curry Paste Rice',
    price: 59,
    options: MEAT_59_79,
  },
  { category: 'อาหารจานเดียว', station: 'kitchen', name_th: 'ข้าวผัดรถไฟ', name_en: 'Railway Fried Rice', price: 69 },
  { category: 'อาหารจานเดียว', station: 'kitchen', name_th: 'ข้าวปลาซาบะ', name_en: 'Grilled Saba Rice', price: 69 },
  {
    category: 'อาหารจานเดียว',
    station: 'kitchen',
    name_th: 'ข้าวไก่เทอริยากิ',
    name_en: 'Teriyaki Chicken Rice',
    price: 59,
  },
  {
    category: 'อาหารจานเดียว',
    station: 'kitchen',
    name_th: 'ข้าวแกงกระหรี่ญี่ปุ่น',
    name_en: 'Japanese Curry Rice',
    price: 89,
  },
  {
    category: 'อาหารจานเดียว',
    station: 'kitchen',
    name_th: 'ข้าวยำไก่แซบ',
    name_en: 'Spicy Crispy Chicken Rice',
    price: 79,
  },
  {
    category: 'อาหารจานเดียว',
    station: 'kitchen',
    name_th: 'ข้าวปีกไก่ทอด',
    name_en: 'Fried Chicken Wings Rice',
    price: 69,
  },
  { category: 'อาหารจานเดียว', station: 'kitchen', name_th: 'ข้าวหมูแดดเดียว', name_en: 'Sun-Dried Pork Rice', price: 79 },
  {
    category: 'อาหารจานเดียว',
    station: 'kitchen',
    name_th: 'ข้าวหมูสามชั้นทอด',
    name_en: 'Crispy Pork Belly Rice',
    price: 79,
  },

  // === 2. สเต็กและข้าวหน้าสเต็ก (15 รายการ — station: kitchen) ===
  // สเต็ก (8)
  {
    category: 'สเต็กและข้าวหน้าสเต็ก',
    station: 'kitchen',
    name_th: 'สเต็กไก่พริกไทยดำ',
    name_en: 'Black Pepper Chicken Steak',
    price: 89,
  },
  {
    category: 'สเต็กและข้าวหน้าสเต็ก',
    station: 'kitchen',
    name_th: 'สเต็กหมูพริกไทยดำ',
    name_en: 'Black Pepper Pork Steak',
    price: 99,
  },
  { category: 'สเต็กและข้าวหน้าสเต็ก', station: 'kitchen', name_th: 'พอร์คชอป', name_en: 'Pork Chop', price: 149 },
  { category: 'สเต็กและข้าวหน้าสเต็ก', station: 'kitchen', name_th: 'สเต็กทีโบน', name_en: 'T-Bone Steak', price: 219 },
  { category: 'สเต็กและข้าวหน้าสเต็ก', station: 'kitchen', name_th: 'สเต็กริบอาย', name_en: 'Ribeye Steak', price: 149 },
  { category: 'สเต็กและข้าวหน้าสเต็ก', station: 'kitchen', name_th: 'สเต็กโคขุน', name_en: 'Beef Steak', price: 139 },
  { category: 'สเต็กและข้าวหน้าสเต็ก', station: 'kitchen', name_th: 'สเต็กแซลมอน', name_en: 'Salmon Steak', price: 209 },
  { category: 'สเต็กและข้าวหน้าสเต็ก', station: 'kitchen', name_th: 'ฟิชแอนด์ชิปส์', name_en: 'Fish and Chips', price: 129 },
  // ข้าวหน้าสเต็ก (7)
  {
    category: 'สเต็กและข้าวหน้าสเต็ก',
    station: 'kitchen',
    name_th: 'ข้าวสเต็กไก่พริกไทยดำ',
    name_en: 'Black Pepper Chicken Steak Rice',
    price: 75,
  },
  {
    category: 'สเต็กและข้าวหน้าสเต็ก',
    station: 'kitchen',
    name_th: 'ข้าวสเต็กหมูพริกไทยดำ',
    name_en: 'Black Pepper Pork Steak Rice',
    price: 85,
  },
  {
    category: 'สเต็กและข้าวหน้าสเต็ก',
    station: 'kitchen',
    name_th: 'ข้าวหน้าพอร์คชอป',
    name_en: 'Pork Chop Rice',
    price: 125,
  },
  {
    category: 'สเต็กและข้าวหน้าสเต็ก',
    station: 'kitchen',
    name_th: 'ข้าวสเต็กเนื้อโคขุน',
    name_en: 'Beef Steak Rice',
    price: 115,
  },
  {
    category: 'สเต็กและข้าวหน้าสเต็ก',
    station: 'kitchen',
    name_th: 'ข้าวหน้าริบอาย',
    name_en: 'Ribeye Steak Rice',
    price: 129,
  },
  {
    category: 'สเต็กและข้าวหน้าสเต็ก',
    station: 'kitchen',
    name_th: 'ข้าวหน้าสเต็กแซลมอน',
    name_en: 'Salmon Steak Rice',
    price: 139,
  },
  {
    category: 'สเต็กและข้าวหน้าสเต็ก',
    station: 'kitchen',
    name_th: 'ข้าวหน้าอกไก่นุ่ม',
    name_en: 'Tender Chicken Breast Rice',
    price: 59,
  },

  // === 3. เส้น (9 รายการ — station: kitchen) ===
  {
    category: 'เส้น',
    station: 'kitchen',
    name_th: 'สปาเก็ตตี้ขี้เมาทะเล',
    name_en: 'Drunken Seafood Spaghetti',
    price: 109,
  },
  { category: 'เส้น', station: 'kitchen', name_th: 'สปาเก็ตตี้คาโบนาร่า', name_en: 'Spaghetti Carbonara', price: 109 },
  {
    category: 'เส้น',
    station: 'kitchen',
    name_th: 'สปาเก็ตตี้พริกแห้งเบคอน',
    name_en: 'Chili Bacon Spaghetti',
    price: 109,
  },
  { category: 'เส้น', station: 'kitchen', name_th: 'สปาเก็ตตี้ซอสเนื้อ', name_en: 'Spaghetti Bolognese', price: 109 },
  {
    category: 'เส้น',
    station: 'kitchen',
    name_th: 'ผัดมาม่า',
    name_en: 'Stir-Fried Instant Noodles',
    price: 49,
    options: MEAT_59_79,
  },
  { category: 'เส้น', station: 'kitchen', name_th: 'ผัดซีอิ๊ว', name_en: 'Pad See Ew', price: 59, options: MEAT_59_79 },
  { category: 'เส้น', station: 'kitchen', name_th: 'ก๋วยเตี๋ยวคั่วไก่', name_en: 'Stir-Fried Chicken Noodles', price: 59 },
  { category: 'เส้น', station: 'kitchen', name_th: 'ผัดไทยกุ้งสด', name_en: 'Pad Thai with Shrimp', price: 79 },
  { category: 'เส้น', station: 'kitchen', name_th: 'สุกี้', name_en: 'Suki', price: 59, options: MEAT_59_79 },

  // === 4. ส้มตำ/ยำ (28 รายการ — station: kitchen) ===
  // ส้มตำ / อีสาน (18)
  { category: 'ส้มตำ/ยำ', station: 'kitchen', name_th: 'ตำไทย', name_en: 'Som Tam Thai', price: 49 },
  { category: 'ส้มตำ/ยำ', station: 'kitchen', name_th: 'ตำปูปลาร้า', name_en: 'Som Tam Pu Pla Ra', price: 49 },
  { category: 'ส้มตำ/ยำ', station: 'kitchen', name_th: 'ตำโคราช', name_en: 'Som Tam Korat', price: 49 },
  { category: 'ส้มตำ/ยำ', station: 'kitchen', name_th: 'ตำแตง', name_en: 'Cucumber Som Tam', price: 49 },
  { category: 'ส้มตำ/ยำ', station: 'kitchen', name_th: 'ตำซั่ว', name_en: 'Som Tam Sua', price: 49 },
  { category: 'ส้มตำ/ยำ', station: 'kitchen', name_th: 'ตำข้าวโพด', name_en: 'Corn Som Tam', price: 49 },
  { category: 'ส้มตำ/ยำ', station: 'kitchen', name_th: 'ตำมะม่วง', name_en: 'Mango Som Tam', price: 49 },
  { category: 'ส้มตำ/ยำ', station: 'kitchen', name_th: 'ตำไหลบัว', name_en: 'Lotus Stem Som Tam', price: 69 },
  { category: 'ส้มตำ/ยำ', station: 'kitchen', name_th: 'ตำคอหมูย่าง', name_en: 'Grilled Pork Neck Som Tam', price: 69 },
  { category: 'ส้มตำ/ยำ', station: 'kitchen', name_th: 'ตำแซลมอน', name_en: 'Salmon Som Tam', price: 179 },
  { category: 'ส้มตำ/ยำ', station: 'kitchen', name_th: 'ตำทะเล', name_en: 'Seafood Som Tam', price: 169 },
  { category: 'ส้มตำ/ยำ', station: 'kitchen', name_th: 'ลาบหมู', name_en: 'Spicy Minced Pork Salad', price: 89 },
  { category: 'ส้มตำ/ยำ', station: 'kitchen', name_th: 'ตับหวาน', name_en: 'Spicy Pork Liver Salad', price: 89 },
  { category: 'ส้มตำ/ยำ', station: 'kitchen', name_th: 'น้ำตกหมู', name_en: 'Spicy Grilled Pork Salad', price: 89 },
  { category: 'ส้มตำ/ยำ', station: 'kitchen', name_th: 'ไส้หมูย่าง', name_en: 'Grilled Pork Intestines', price: 79 },
  { category: 'ส้มตำ/ยำ', station: 'kitchen', name_th: 'คอหมูย่าง', name_en: 'Grilled Pork Neck', price: 89 },
  { category: 'ส้มตำ/ยำ', station: 'kitchen', name_th: 'ลาบหมูทอด', name_en: 'Deep-Fried Pork Larb', price: 130 },
  { category: 'ส้มตำ/ยำ', station: 'kitchen', name_th: 'สะโพกไก่ย่าง', name_en: 'Grilled Chicken Thigh', price: 79 },
  // ยำ (10)
  { category: 'ส้มตำ/ยำ', station: 'kitchen', name_th: 'ยำวุ้นเส้น', name_en: 'Glass Noodle Spicy Salad', price: 89 },
  { category: 'ส้มตำ/ยำ', station: 'kitchen', name_th: 'ยำมาม่า', name_en: 'Instant Noodle Spicy Salad', price: 89 },
  { category: 'ส้มตำ/ยำ', station: 'kitchen', name_th: 'ยำเส้นแก้ว', name_en: 'Kelp Noodle Spicy Salad', price: 89 },
  { category: 'ส้มตำ/ยำ', station: 'kitchen', name_th: 'ยำปลาดุกฟู', name_en: 'Crispy Catfish Spicy Salad', price: 130 },
  { category: 'ส้มตำ/ยำ', station: 'kitchen', name_th: 'ยำไก่แซบ', name_en: 'Spicy Crispy Chicken Salad', price: 69 },
  {
    category: 'ส้มตำ/ยำ',
    station: 'kitchen',
    name_th: 'ยำไหลบัวกุ้งสด',
    name_en: 'Lotus Stem & Fresh Shrimp Salad',
    price: 179,
  },
  { category: 'ส้มตำ/ยำ', station: 'kitchen', name_th: 'ยำทะเล', name_en: 'Seafood Spicy Salad', price: 159 },
  { category: 'ส้มตำ/ยำ', station: 'kitchen', name_th: 'ยำแซลมอน', name_en: 'Salmon Spicy Salad', price: 179 },
  { category: 'ส้มตำ/ยำ', station: 'kitchen', name_th: 'หมูมะนาว', name_en: 'Spicy Lime Pork', price: 140 },
  { category: 'ส้มตำ/ยำ', station: 'kitchen', name_th: 'ยำรวมมิตร', name_en: 'Mixed Spicy Salad', price: 159 },

  // === 5. ของทานเล่น (10 รายการ — station: kitchen) ===
  {
    category: 'ของทานเล่น',
    station: 'kitchen',
    name_th: 'ชีสบอล',
    name_en: 'Cheese Balls',
    price: 89,
    options: SIZE(70),
  },
  {
    category: 'ของทานเล่น',
    station: 'kitchen',
    name_th: 'กุ้งโรล',
    name_en: 'Shrimp Rolls',
    price: 89,
    options: SIZE(60),
  },
  {
    category: 'ของทานเล่น',
    station: 'kitchen',
    name_th: 'เฟรนช์ฟรายส์',
    name_en: 'French Fries',
    price: 69,
    options: SIZE(30),
  },
  {
    category: 'ของทานเล่น',
    station: 'kitchen',
    name_th: 'นักเก็ต',
    name_en: 'Chicken Nuggets',
    price: 79,
    options: SIZE(40),
  },
  {
    category: 'ของทานเล่น',
    station: 'kitchen',
    name_th: 'คางกุ้งทอด',
    name_en: 'Crispy Shrimp Chin',
    price: 69,
    options: SIZE(40),
  },
  {
    category: 'ของทานเล่น',
    station: 'kitchen',
    name_th: 'หนังไก่ทอด',
    name_en: 'Crispy Chicken Skin',
    price: 69,
    options: SIZE(50),
  },
  {
    category: 'ของทานเล่น',
    station: 'kitchen',
    name_th: 'ไก่คาราเกะ',
    name_en: 'Chicken Karaage',
    price: 69,
    options: SIZE(70),
  },
  { category: 'ของทานเล่น', station: 'kitchen', name_th: 'เกี๊ยวซ่า', name_en: 'Gyoza', price: 99, options: SIZE(70) },
  {
    category: 'ของทานเล่น',
    station: 'kitchen',
    name_th: 'ปอเปี๊ยะทอด',
    name_en: 'Fried Spring Rolls',
    price: 89,
    options: SIZE(70),
  },
  { category: 'ของทานเล่น', station: 'kitchen', name_th: 'ถุงทอง', name_en: 'Golden Bags', price: 79, options: SIZE(50) },

  // === 6. เครื่องดื่ม (27 รายการ — station: bar) ===
  // กาแฟ (8)
  {
    category: 'เครื่องดื่ม',
    station: 'bar',
    name_th: 'อเมริกาโน่',
    name_en: 'AMERICANO',
    price: 45,
    options: opts(['ร้อน', 0], ['เย็น', 5]),
  },
  {
    category: 'เครื่องดื่ม',
    station: 'bar',
    name_th: 'อเมริกาโน่น้ำส้ม',
    name_en: 'ORANGE AMERICANO',
    price: 60,
    options: opts(['เย็น', 0]),
  },
  { category: 'เครื่องดื่ม', station: 'bar', name_th: 'ลาเต้', name_en: 'LATTE', price: 45, options: HOT_ICE_FRAPPE },
  {
    category: 'เครื่องดื่ม',
    station: 'bar',
    name_th: 'เอสเพรสโซ่',
    name_en: 'ESPRESSO',
    price: 45,
    options: HOT_ICE_FRAPPE,
  },
  {
    category: 'เครื่องดื่ม',
    station: 'bar',
    name_th: 'คาปูชิโน่',
    name_en: 'CAPPUCCINO',
    price: 45,
    options: HOT_ICE_FRAPPE,
  },
  { category: 'เครื่องดื่ม', station: 'bar', name_th: 'มอคค่า', name_en: 'MOCHA', price: 45, options: HOT_ICE_FRAPPE },
  {
    category: 'เครื่องดื่ม',
    station: 'bar',
    name_th: 'คาราเมลมัคคิอาโต้',
    name_en: 'CARAMEL MACCHIATO',
    price: 45,
    options: HOT_ICE_FRAPPE,
  },
  { category: 'เครื่องดื่ม', station: 'bar', name_th: 'โกโก้', name_en: 'COCOA', price: 45, options: HOT_ICE_FRAPPE },
  // ชาเขียว (3)
  {
    category: 'เครื่องดื่ม',
    station: 'bar',
    name_th: 'ชาเขียวนม',
    name_en: 'GREEN TEA MILK',
    price: 50,
    options: ICE_FRAPPE,
  },
  {
    category: 'เครื่องดื่ม',
    station: 'bar',
    name_th: 'ชาเขียวน้ำผึ้ง',
    name_en: 'GREEN TEA HONEY',
    price: 40,
    options: ICE_FRAPPE,
  },
  {
    category: 'เครื่องดื่ม',
    station: 'bar',
    name_th: 'ชาเขียวมะนาวโซดา',
    name_en: 'GREEN TEA LEMON SODA',
    price: 40,
    options: ICE_FRAPPE,
  },
  // ชาไทย (3)
  { category: 'เครื่องดื่ม', station: 'bar', name_th: 'ชานม', name_en: 'THAI TEA MILK', price: 50, options: ICE_FRAPPE },
  { category: 'เครื่องดื่ม', station: 'bar', name_th: 'ชาดำ', name_en: 'THAI BLACK TEA', price: 40, options: ICE_FRAPPE },
  {
    category: 'เครื่องดื่ม',
    station: 'bar',
    name_th: 'ชามะนาว',
    name_en: 'LEMON THAI TEA',
    price: 40,
    options: ICE_FRAPPE,
  },
  // ไม่มีคาเฟอีน (3)
  {
    category: 'เครื่องดื่ม',
    station: 'bar',
    name_th: 'แดงมะนาวโซดา',
    name_en: 'RED SOUR SODA',
    price: 40,
    options: ICE_FRAPPE,
  },
  {
    category: 'เครื่องดื่ม',
    station: 'bar',
    name_th: 'น้ำผึ้งมะนาว',
    name_en: 'HONEY LEMON',
    price: 40,
    options: ICE_FRAPPE,
  },
  {
    category: 'เครื่องดื่ม',
    station: 'bar',
    name_th: 'น้ำผึ้งมะนาวโซดา',
    name_en: 'HONEY LEMON SODA',
    price: 40,
    options: ICE_FRAPPE,
  },
  // นม (4)
  { category: 'เครื่องดื่ม', station: 'bar', name_th: 'นมสด', name_en: 'FRESH MILK', price: 50, options: ICE_FRAPPE },
  {
    category: 'เครื่องดื่ม',
    station: 'bar',
    name_th: 'นมสดคาราเมล',
    name_en: 'CARAMEL MILK',
    price: 50,
    options: ICE_FRAPPE,
  },
  {
    category: 'เครื่องดื่ม',
    station: 'bar',
    name_th: 'นมสดน้ำผึ้ง',
    name_en: 'HONEY MILK',
    price: 50,
    options: ICE_FRAPPE,
  },
  { category: 'เครื่องดื่ม', station: 'bar', name_th: 'นมเย็น', name_en: 'PINK MILK', price: 50, options: ICE_FRAPPE },
  // อิตาเลียนโซดา (6)
  {
    category: 'เครื่องดื่ม',
    station: 'bar',
    name_th: 'สตอเบอรี่มะนาวโซดา',
    name_en: 'STRAWBERRY LEMON SODA',
    price: 40,
    options: ICE_FRAPPE,
  },
  {
    category: 'เครื่องดื่ม',
    station: 'bar',
    name_th: 'ลิ้นจี่มะนาวโซดา',
    name_en: 'LYCHEE LEMON SODA',
    price: 40,
    options: ICE_FRAPPE,
  },
  {
    category: 'เครื่องดื่ม',
    station: 'bar',
    name_th: 'บลูเบอรี่มะนาวโซดา',
    name_en: 'BLUEBERRY LEMON SODA',
    price: 40,
    options: ICE_FRAPPE,
  },
  {
    category: 'เครื่องดื่ม',
    station: 'bar',
    name_th: 'แอปเปิลมะนาวโซดา',
    name_en: 'APPLE LEMON SODA',
    price: 40,
    options: ICE_FRAPPE,
  },
  {
    category: 'เครื่องดื่ม',
    station: 'bar',
    name_th: 'บลูฮาวายมะนาวโซดา',
    name_en: 'BLUEHAWAII LEMON SODA',
    price: 40,
    options: ICE_FRAPPE,
  },
  {
    category: 'เครื่องดื่ม',
    station: 'bar',
    name_th: 'เสาวรสมะนาวโซดา',
    name_en: 'PASSION FRUIT LEMON SODA',
    price: 40,
    options: ICE_FRAPPE,
  },
];

const dbPath = path.resolve(process.argv[2] ?? path.resolve(import.meta.dirname, '../data/hub.db'));
fs.mkdirSync(path.dirname(dbPath), { recursive: true });
const db = openDb(dbPath);
seedIfEmpty(db);

try {
  const hub = new Hub(db);
  const adminRow = db
    .prepare("SELECT id, username, name, role FROM staff WHERE role = 'owner' AND active = 1 LIMIT 1")
    .get();
  if (!adminRow) {
    console.error('No active owner account found in database.');
    process.exit(1);
  }
  const actor = {
    staff: { id: adminRow.id, username: adminRow.username, name: adminRow.name, role: adminRow.role },
    terminal_id: 'menu-import',
  };

  // Soft-delete existing active menu items (preserves past order snapshots cleanly)
  const existing = hub.listMenu();
  for (const old of existing) {
    hub.removeMenuItem(actor, { idempotency_key: ulid(), menu_item_id: old.id });
  }

  // Clear old empty categories and register the 6 main categories in natural display order
  for (const oldCat of hub.listCategories()) {
    hub.removeCategory(actor, { idempotency_key: ulid(), category_id: oldCat.id });
  }
  const desiredCategories = [...new Set(MENU_DATA.map((m) => m.category))];
  for (const catName of desiredCategories) {
    hub.addCategory(actor, { idempotency_key: ulid(), name: catName });
  }

  // Insert FAIRFAE CAFE menu items with category-local sort_order so display order matches the printed menu
  const catOrder = new Map();
  for (const item of MENU_DATA) {
    const seq = (catOrder.get(item.category) ?? 0) + 1;
    catOrder.set(item.category, seq);
    hub.addMenuItem(actor, {
      idempotency_key: ulid(),
      name_th: item.name_th,
      name_en: item.name_en,
      price_satang: satang(item.price),
      category: item.category,
      station: item.station,
      sort_order: seq,
      options: item.options,
    });
  }

  const finalMenu = hub.listMenu();
  const finalItemMods = hub.listModifiers().filter((m) => m.menu_item_id !== null);
  const categories = [...new Set(finalMenu.map((m) => m.category))];
  console.log(
    `Replaced ${existing.length} old items with ${finalMenu.length} FAIRFAE CAFE menu items across ${categories.length} categories (${finalItemMods.length} item-specific options).`,
  );
} finally {
  db.close();
}
