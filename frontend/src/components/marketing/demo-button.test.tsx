import {render, screen, fireEvent, waitFor} from '@testing-library/react';
import {describe, it, expect, vi, beforeEach} from 'vitest';
import {DemoButton} from './demo-button';
const mocks=vi.hoisted(()=>({api:vi.fn(),assign:vi.fn()}));
vi.mock('@/lib/api/client',()=>({apiRequest:mocks.api}));
beforeEach(()=>{vi.clearAllMocks();Object.defineProperty(window,'location',{configurable:true,value:{assign:mocks.assign}});});
describe('Explore demo account',()=>{
 it('signs in to the demo and opens the dashboard',async()=>{
  mocks.api.mockResolvedValue({data:{}});
  render(<DemoButton/>);
  fireEvent.click(screen.getByRole('button',{name:/Explore demo account/}));
  await waitFor(()=>expect(mocks.assign).toHaveBeenCalledWith('/dashboard'));
  expect(mocks.api).toHaveBeenCalledWith('/auth/demo/',{method:'POST',body:{}});
 });
 it('explains when the demo cannot open',async()=>{
  mocks.api.mockRejectedValue(new Error('The demo account is being refreshed. Try again in a minute.'));
  render(<DemoButton/>);
  fireEvent.click(screen.getByRole('button',{name:/Explore demo account/}));
  expect(await screen.findByRole('alert')).toHaveTextContent('being refreshed');
  expect(mocks.assign).not.toHaveBeenCalled();
  expect(screen.getByRole('button',{name:/Explore demo account/})).not.toBeDisabled();
 });
 it('has a compact link for the site menu',()=>{
  render(<DemoButton variant="nav"/>);
  expect(screen.getByRole('button',{name:'Live demo'})).toBeInTheDocument();
 });
});
