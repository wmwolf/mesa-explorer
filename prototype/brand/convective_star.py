"""Brand texture: a star with a convective envelope. Writes convective-star-<ink>.svg.

Two contour families, computed rather than drawn:

- Envelope: streamlines of axisymmetric convection cells. The stream function is
  psi = r f(r) sin(theta)^2 P_l'(cos theta) with l = 10, where f is the
  combination of spherical Bessel functions j_l(kr) and y_l(kr) that vanishes at
  r = 0.62 and r = 1, so nothing flows through either boundary. Levels are at
  equal steps of psi, so equal mass flows between neighbors at uniform density.
- Interior: density of an n = 3 polytrope, at equal steps of log(density).

The heavier lines are the two boundaries of the convection zone.
Needs numpy, scipy and matplotlib:  python3 convective_star.py
"""

import matplotlib

matplotlib.use("agg")
import matplotlib.pyplot as plt
import numpy as np
from scipy.integrate import solve_ivp
from scipy.optimize import brentq
from scipy.special import eval_legendre, spherical_jn, spherical_yn

INKS = {"amber": "#E8A33D", "midnight": "#16243F", "paper": "#FAF7F1"}
SIZE = 100  # the star's radius in SVG units
DEGREE, BASE = 10, 0.62


def stream_function():
    """x, y and psi (scaled to peak at 1) over the convection zone."""
    def f(r, k):
        return spherical_jn(DEGREE, k * r) * spherical_yn(DEGREE, k) - spherical_jn(DEGREE, k) * spherical_yn(DEGREE, k * r)

    ks = np.linspace(DEGREE, 40, 3000)
    ends = f(BASE, ks)
    first = np.flatnonzero(ends[:-1] * ends[1:] < 0)[0]
    k = brentq(lambda k: f(BASE, k), ks[first], ks[first + 1])
    r, theta = np.meshgrid(np.linspace(BASE, 1, 200), np.linspace(0, 2 * np.pi, 2881))
    c = np.cos(theta)
    # sin^2 P_l' written without dividing by sin^2, which vanishes at the poles
    angular = DEGREE * (eval_legendre(DEGREE - 1, c) - c * eval_legendre(DEGREE, c))
    psi = r * f(r, k) * angular
    return r * np.sin(theta), r * c, psi / np.abs(psi).max()


def density_radii(step=0.5):
    """Radii inside the convection zone where log density has fallen by each step."""
    surface = lambda x, state: state[0]
    surface.terminal = True
    star = solve_ivp(lambda x, s: [s[1], -max(s[0], 0) ** 3 - 2 * s[1] / x], (1e-6, 10), [1, 0],
                     events=surface, rtol=1e-9, atol=1e-11, dense_output=True)
    x = np.linspace(1e-6, star.t[-1] * BASE, 4000)
    log_density = 3 * np.log10(star.sol(x)[0])
    levels = np.arange(-step, log_density[-1], -step)
    return np.interp(-levels, -log_density, x / star.t[-1])


def contour_paths(x, y, values, levels):
    out = []
    for segments in plt.contour(x, y, values, levels=levels).allsegs:
        for points in segments:
            if len(points) > 8:
                out.append("M" + " L".join(f"{a * SIZE:.1f},{-b * SIZE:.1f}" for a, b in points[::4]) + " Z")
    plt.close("all")
    return " ".join(out)


if __name__ == "__main__":
    cells = contour_paths(*stream_function(), [-0.75, -0.55, -0.35, -0.15, 0.15, 0.35, 0.55, 0.75])
    radii = density_radii()
    for ink, color in INKS.items():
        line = 'vector-effect="non-scaling-stroke"'
        shapes = [f'<path {line} d="{cells}" stroke-width="1" opacity=".55"/>']
        shapes += [f'<circle {line} r="{SIZE * r:.1f}" stroke-width="1" opacity=".4"/>' for r in radii]
        shapes += [f'<circle {line} r="{SIZE * r:.1f}" stroke-width="1.8"/>' for r in (BASE, 1)]
        with open(f"convective-star-{ink}.svg", "w", encoding="utf-8") as file:
            file.write('<svg xmlns="http://www.w3.org/2000/svg" viewBox="-102 -102 204 204" role="img">'
                       "<title>Convection cells around a polytropic interior</title>"
                       f'<g fill="none" stroke="{color}" stroke-linejoin="round" stroke-linecap="round">'
                       + "".join(shapes) + "</g></svg>\n")
    print(f"{len(radii)} density contours at r =", np.round(radii, 2))
