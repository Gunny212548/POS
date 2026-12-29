import { test } from 'node:test';
import assert from 'node:assert/strict';
import { hasPermission, isRole, permissionsFor, ROLES, type Role, type Staff } from './types.ts';

const staff = (role: Role): Staff => ({ id: 'id', username: role, name: role, role });

test('owner holds every permission', () => {
  assert.ok(hasPermission(staff('owner'), 'void'));
  assert.ok(hasPermission(staff('owner'), 'discount'));
  assert.ok(hasPermission(staff('owner'), 'refund'));
  assert.ok(hasPermission(staff('owner'), 'open_drawer'));
});

test('manager may void, discount and refund; cashier opens the drawer and shift', () => {
  assert.ok(hasPermission(staff('manager'), 'void'));
  assert.ok(hasPermission(staff('cashier'), 'take_payment'));
  assert.ok(hasPermission(staff('cashier'), 'open_drawer'));
  assert.ok(!hasPermission(staff('cashier'), 'void'));
  assert.ok(!hasPermission(staff('cashier'), 'refund'));
});

test('employee may take payment at table; kitchen holds no permissions', () => {
  assert.deepEqual(permissionsFor('employee'), ['take_payment']);
  assert.ok(hasPermission(staff('employee'), 'take_payment'));
  assert.ok(!hasPermission(staff('employee'), 'void'));
  assert.ok(!hasPermission(staff('employee'), 'open_drawer'));
  assert.deepEqual(permissionsFor('kitchen'), []);
  assert.ok(!hasPermission(staff('kitchen'), 'take_payment'));
  assert.ok(!hasPermission(staff('kitchen'), 'void'));
  assert.ok(!hasPermission(staff('kitchen'), 'open_drawer'));
});

test('every role has a permission list', () => {
  for (const role of ROLES) assert.ok(Array.isArray(permissionsFor(role)));
});

test('isRole rejects unknown and legacy roles', () => {
  assert.ok(isRole('owner'));
  assert.ok(isRole('employee'));
  assert.ok(!isRole('admin'));
  assert.ok(!isRole('waiter'));
  assert.ok(!isRole('root'));
  assert.ok(!isRole(undefined));
});
