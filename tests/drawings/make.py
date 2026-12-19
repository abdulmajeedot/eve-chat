"""Test drawings for the drawing compare app: motor end plate EP-210, a base and three variants.

Each variant is a copy of the base file with some parts edited, added or deleted, the way a
designer makes a revision, so untouched parts keep their DWG handles.
Run: python make.py <out dir>
"""
import math
import sys
from pathlib import Path

import ezdxf
from ezdxf.enums import TextEntityAlignment

OUT = Path(sys.argv[1])
OUT.mkdir(parents=True, exist_ok=True)

LAYERS = {"OUTLINE": 7, "HOLES": 7, "CENTER": 1, "DIMS": 3, "TEXT": 7, "TITLE": 8, "HIDDEN": 5}


def tag(e, name):
    """Remember which feature a part is, so the variants can find it again."""
    e.set_xdata("EP210", [(1000, name)])
    return e


def find(msp, name):
    for e in msp:
        if e.has_xdata("EP210") and e.get_xdata("EP210")[0].value == name:
            return e
    raise KeyError(name)


def plate(msp, w, h, r):
    """Outline with rounded corners, as one closed polyline with bulges."""
    b = math.tan(math.radians(90) / 4)
    pts = [(r, 0, 0), (w - r, 0, b), (w, r, 0), (w, h - r, b), (w - r, h, 0), (r, h, b), (0, h - r, 0), (0, r, b)]
    return tag(msp.add_lwpolyline(pts, format="xyb", close=True, dxfattribs={"layer": "OUTLINE"}), "outline")


def hole(msp, name, x, y, d):
    c = tag(msp.add_circle((x, y), d / 2, dxfattribs={"layer": "HOLES"}), name)
    k = d / 2 + 3
    tag(msp.add_line((x - k, y), (x + k, y), dxfattribs={"layer": "CENTER", "linetype": "CENTER"}), name + ":cx")
    tag(msp.add_line((x, y - k), (x, y + k), dxfattribs={"layer": "CENTER", "linetype": "CENTER"}), name + ":cy")
    return c


def move_hole(msp, name, x, y):
    for part in (name, name + ":cx", name + ":cy"):
        e = find(msp, part)
        if e.dxftype() == "CIRCLE":
            dx, dy = x - e.dxf.center.x, y - e.dxf.center.y
            e.dxf.center = (x, y)
        else:
            e.dxf.start = (e.dxf.start.x + dx, e.dxf.start.y + dy)
            e.dxf.end = (e.dxf.end.x + dx, e.dxf.end.y + dy)


def delete(msp, *names):
    for n in names:
        msp.delete_entity(find(msp, n))


def keyway(msp, w, depth, bore_r, cx, cy):
    x0, x1 = cx - w / 2, cx + w / 2
    y_in = cy + math.sqrt(bore_r**2 - (w / 2) ** 2)
    top = cy + bore_r + depth
    return tag(msp.add_lwpolyline([(x0, y_in), (x0, top), (x1, top), (x1, y_in)], dxfattribs={"layer": "OUTLINE"}), "keyway")


def dim_h(msp, name, x0, x1, y, at):
    d = msp.add_linear_dim(base=(x0, at), p1=(x0, y), p2=(x1, y), dimstyle="EP", dxfattribs={"layer": "DIMS"})
    d.render()
    return tag(d.dimension, name)


def dim_v(msp, name, y0, y1, x, at):
    d = msp.add_linear_dim(base=(at, y0), p1=(x, y0), p2=(x, y1), angle=90, dimstyle="EP", dxfattribs={"layer": "DIMS"})
    d.render()
    return tag(d.dimension, name)


def dim_d(msp, name, cx, cy, r, ang):
    d = msp.add_diameter_dim(center=(cx, cy), radius=r, angle=ang, dimstyle="EP", dxfattribs={"layer": "DIMS"})
    d.render()
    return tag(d.dimension, name)


def note(msp, name, txt, x, y, h=3.5, layer="TEXT"):
    t = msp.add_text(txt, height=h, dxfattribs={"layer": layer})
    t.set_placement((x, y), align=TextEntityAlignment.LEFT)
    return tag(t, name)


def set_text(msp, name, txt):
    find(msp, name).dxf.text = txt


def title_block(msp, part, rev, desc):
    x, y = 170, -70
    tag(msp.add_lwpolyline([(x, y), (x + 120, y), (x + 120, y + 30), (x, y + 30)], close=True, dxfattribs={"layer": "TITLE"}), "tb:frame")
    tag(msp.add_line((x, y + 15), (x + 120, y + 15), dxfattribs={"layer": "TITLE"}), "tb:mid")
    tag(msp.add_line((x + 90, y), (x + 90, y + 30), dxfattribs={"layer": "TITLE"}), "tb:rev")
    note(msp, "tb:part", part, x + 3, y + 19, 5, "TITLE")
    note(msp, "tb:desc", desc, x + 3, y + 5, 3, "TITLE")
    note(msp, "tb:revno", rev, x + 95, y + 19, 5, "TITLE")
    note(msp, "tb:mat", "AL 6061-T6", x + 93, y + 5, 2.5, "TITLE")


def base():
    doc = ezdxf.new("R2000", setup=True, units=4)  # millimetres
    for name, color in LAYERS.items():
        doc.layers.add(name, color=color, linetype="CENTER" if name == "CENTER" else "HIDDEN" if name == "HIDDEN" else "Continuous")
    st = doc.dimstyles.duplicate_entry("EZDXF", "EP")
    st.dxf.dimtxt, st.dxf.dimasz, st.dxf.dimexe, st.dxf.dimexo, st.dxf.dimdec, st.dxf.dimlfac = 3.5, 3, 2, 1.5, 0, 1
    msp = doc.modelspace()
    W, H = 240, 140
    plate(msp, W, H, 10)
    tag(msp.add_circle((120, 70), 20, dxfattribs={"layer": "OUTLINE"}), "bore")
    tag(msp.add_line((95, 70), (145, 70), dxfattribs={"layer": "CENTER", "linetype": "CENTER"}), "bore:cx")
    tag(msp.add_line((120, 45), (120, 95), dxfattribs={"layer": "CENTER", "linetype": "CENTER"}), "bore:cy")
    keyway(msp, 8, 3.3, 20, 120, 70)
    tag(msp.add_circle((120, 70), 32, dxfattribs={"layer": "HIDDEN", "linetype": "HIDDEN"}), "bearing")
    for i, (x, y) in enumerate([(20, 20), (220, 20), (20, 120), (220, 120)], 1):
        hole(msp, f"h{i}", x, y, 12)
    # bolt circle for the cover, 6 × M6 tapped
    for i in range(6):
        a = math.radians(30 + 60 * i)
        hole(msp, f"t{i + 1}", 120 + 45 * math.cos(a), 70 + 45 * math.sin(a), 5)
    tag(msp.add_circle((120, 70), 45, dxfattribs={"layer": "CENTER", "linetype": "CENTER"}), "pcd")
    dim_h(msp, "dim:w", 0, W, 0, -15)
    dim_v(msp, "dim:h", 0, H, W, W + 15)
    dim_h(msp, "dim:holes", 20, 220, 120, H + 12)
    dim_d(msp, "dim:bore", 120, 70, 20, 135)
    note(msp, "n:holes", "4X Ø12 THRU", 5, -40)
    note(msp, "n:taps", "6X M6 ON PCD Ø90", 5, -46)
    note(msp, "n:break", "BREAK ALL EDGES 0.5", 5, -52)
    title_block(msp, "EP-210", "REV -", "MOTOR END PLATE")
    return doc


def save(doc, name):
    p = OUT / f"{name}.dxf"
    doc.saveas(p)
    print("wrote", p)


save(base(), "EP-210_base")

# A: shaft grows to 45 mm, so bore, keyway, bearing seat and bore dimension change
doc = ezdxf.readfile(OUT / "EP-210_base.dxf")
msp = doc.modelspace()
find(msp, "bore").dxf.radius = 22.5
find(msp, "bearing").dxf.radius = 35
delete(msp, "keyway", "dim:bore")
keyway(msp, 10, 3.3, 22.5, 120, 70)
dim_d(msp, "dim:bore", 120, 70, 22.5, 135)
set_text(msp, "tb:revno", "VAR A")
set_text(msp, "tb:desc", "MOTOR END PLATE - 45 SHAFT")
save(doc, "EP-210_A")

# B: plate 20 wider, right holes follow it, two extra Ø10 mounting holes
doc = ezdxf.readfile(OUT / "EP-210_base.dxf")
msp = doc.modelspace()
delete(msp, "outline", "dim:w", "dim:h", "dim:holes")
plate(msp, 260, 140, 10)
move_hole(msp, "h2", 240, 20)
move_hole(msp, "h4", 240, 120)
hole(msp, "h5", 130, 10, 10)
hole(msp, "h6", 130, 130, 10)
dim_h(msp, "dim:w", 0, 260, 0, -15)
dim_v(msp, "dim:h", 0, 140, 260, 275)
dim_h(msp, "dim:holes", 20, 240, 120, 152)
set_text(msp, "n:holes", "4X Ø12 THRU, 2X Ø10 THRU")
set_text(msp, "tb:revno", "VAR B")
set_text(msp, "tb:desc", "MOTOR END PLATE - WIDE")
save(doc, "EP-210_B")

# C: lightweight, bottom holes gone, a lightening slot, thinner note
doc = ezdxf.readfile(OUT / "EP-210_base.dxf")
msp = doc.modelspace()
for n in ("h1", "h2"):
    delete(msp, n, n + ":cx", n + ":cy")
b = math.tan(math.radians(180) / 4)
tag(msp.add_lwpolyline([(57, 2, 0), (183, 2, b), (183, 14, 0), (57, 14, b)], format="xyb", close=True, dxfattribs={"layer": "OUTLINE"}), "slot")
set_text(msp, "n:holes", "2X Ø12 THRU")
note(msp, "n:slot", "SLOT 126 X 12 THRU", 5, -58)
set_text(msp, "tb:revno", "VAR C")
set_text(msp, "tb:desc", "MOTOR END PLATE - LIGHT")
save(doc, "EP-210_C")
