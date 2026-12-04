import assert from 'node:assert/strict';
import test from 'node:test';
import {
  isAuthenticatedScreen,
  popNavigationEntry,
  pushNavigationEntry,
  type NavigationEntry,
} from './navigationHistory.ts';

test('pushNavigationEntry preserves params and avoids consecutive duplicate entries', () => {
  let stack: NavigationEntry[] = [{ screen: 'login', params: {} }];
  stack = pushNavigationEntry(stack, 'dashboard', { storeName: 'بقالة الأمانة' });
  assert.equal(stack.length, 1);
  assert.equal(stack[0].screen, 'dashboard');

  stack = pushNavigationEntry(stack, 'pos', {});
  stack = pushNavigationEntry(stack, 'addProduct', { initialBarcode: '629100123' });
  stack = pushNavigationEntry(stack, 'addProduct', { initialBarcode: '629100123' });
  assert.equal(stack.length, 3);
  assert.deepEqual(stack[2], { screen: 'addProduct', params: { initialBarcode: '629100123' } });
});

test('popNavigationEntry restores previous screen and its exact params', () => {
  let stack: NavigationEntry[] = [{ screen: 'dashboard', params: {} }];
  stack = pushNavigationEntry(stack, 'customers', {});
  stack = pushNavigationEntry(stack, 'statement', { customerId: 7, customerName: 'أحمد' });
  stack = pushNavigationEntry(stack, 'returns', { customerId: 7 });

  const step1 = popNavigationEntry(stack);
  assert.equal(step1.didPop, true);
  assert.equal(step1.target.screen, 'statement');
  assert.deepEqual(step1.target.params, { customerId: 7, customerName: 'أحمد' });

  const step2 = popNavigationEntry(step1.history);
  assert.equal(step2.didPop, true);
  assert.equal(step2.target.screen, 'customers');
});

test('popNavigationEntry falls back from register to login and keeps login pinned', () => {
  const fromRegister = popNavigationEntry([{ screen: 'register', params: {} }]);
  assert.equal(fromRegister.didPop, false);
  assert.equal(fromRegister.target.screen, 'login');

  const fromLogin = popNavigationEntry([{ screen: 'login', params: {} }]);
  assert.equal(fromLogin.didPop, false);
  assert.equal(fromLogin.target.screen, 'login');
});

test('isAuthenticatedScreen distinguishes authenticated workspace screens from auth/owner', () => {
  assert.equal(isAuthenticatedScreen('pos'), true);
  assert.equal(isAuthenticatedScreen('settings'), true);
  assert.equal(isAuthenticatedScreen('login'), false);
  assert.equal(isAuthenticatedScreen('register'), false);
  assert.equal(isAuthenticatedScreen('owner'), false);
});
