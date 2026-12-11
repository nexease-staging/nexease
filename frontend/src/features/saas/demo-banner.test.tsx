import {render, screen, fireEvent, waitFor} from '@testing-library/react';
import {describe, it, expect, vi, beforeEach} from 'vitest';
import DemoBanner from './demo-banner';
const mocks=vi.hoisted(()=>({demo:true,signOut:vi.fn(),assign:vi.fn()}));
vi.mock('@/features/auth/auth-context',()=>({useAuth:()=>({authentication:{authentication:{type:'session',authenticated:true,demo:mocks.demo}},signOut:mocks.signOut})}));
beforeEach(()=>{vi.clearAllMocks();mocks.demo=true;Object.defineProperty(window,'location',{configurable:true,value:{assign:mocks.assign}});});
describe('demo banner',()=>{
 it('is hidden for real accounts',()=>{mocks.demo=false;const {container}=render(<DemoBanner/>);expect(container).toBeEmptyDOMElement();});
 it('tells visitors nothing is saved and leads to sign-up',async()=>{
  render(<DemoBanner/>);
  expect(screen.getByRole('status')).toHaveTextContent('nothing you change is saved');
  fireEvent.click(screen.getByRole('button',{name:'Create your free workspace'}));
  await waitFor(()=>expect(mocks.assign).toHaveBeenCalledWith('/signup'));
  expect(mocks.signOut).toHaveBeenCalled();
 });
 it('still leaves when sign-out cannot be confirmed',async()=>{
  mocks.signOut.mockRejectedValue(new Error('offline'));
  render(<DemoBanner/>);
  fireEvent.click(screen.getByRole('button',{name:'Exit demo'}));
  await waitFor(()=>expect(mocks.assign).toHaveBeenCalledWith('/'));
 });
});
