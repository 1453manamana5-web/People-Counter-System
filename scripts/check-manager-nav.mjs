import assert from "node:assert/strict";

// Run against the signed-in emulator dashboard. The bar, labels and icons
// should stay put while pressing, dragging and switching between pages.
export async function checkManagerNav(page){
  const nav=page.locator(".glass-nav"),buttons=nav.locator("button");
  await nav.waitFor();
  const size=page.viewportSize();
  const bounds=()=>nav.evaluate(el=>[el,...el.querySelectorAll("button,svg")].map(item=>{
    const {x,y,width,height}=item.getBoundingClientRect();
    return [x,y,width,height];
  }));
  const count=await buttons.count();
  assert.ok(count>=5);
  for(const viewport of [{width:320,height:568},{width:390,height:844},{width:844,height:390},size]){
    await page.setViewportSize(viewport);
    await page.evaluate(()=>document.fonts.ready);
    const baseline=await bounds();
    const point=i=>{
      const [x,y,w,h]=baseline[1+i*2];
      return [x+w/2,y+h/2];
    };
    for(let i=1;i<=count;i++){
      const target=i%count;
      await page.mouse.move(...point(target));
      await page.mouse.down();
      // Sample the held state after the former press animation would finish.
      if(i===1)await page.waitForTimeout(150);
      assert.deepEqual(await bounds(),baseline,"button moved while pressed");
      await page.mouse.up();
      await buttons.nth(target).and(nav.locator('[aria-current="page"]')).waitFor();
      await page.evaluate(()=>window.scrollTo(0,document.body.scrollHeight));
      assert.deepEqual(await bounds(),baseline,"tab or scroll changed menu position");
    }
    await page.mouse.move(...point(0));
    await page.mouse.down();
    await page.mouse.move(...point(1),{steps:4});
    await nav.locator("[data-preview]").waitFor();
    assert.deepEqual(await bounds(),baseline,"drag changed menu position");
    await page.mouse.up();
    assert.equal(await buttons.nth(1).getAttribute("aria-current"),"page");
    await buttons.first().click();
    await page.evaluate(()=>window.scrollTo(0,0));
  }
}
